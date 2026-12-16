-- pgTAP RLS & State Machine / Append-Only Tests for Slice 3 (run via: supabase test db)
BEGIN;
SELECT plan(6);

INSERT INTO auth.users (id, email)
VALUES
  ('11111111-1111-4111-8111-111111111111', 'owner@fixspin.test'),
  ('33333333-3333-4333-8333-333333333333', 'tech@fixspin.test')
ON CONFLICT (id) DO NOTHING;

UPDATE public.profiles SET role = 'technician' WHERE id = '33333333-3333-4333-8333-333333333333';

SELECT public.register_device_tx(
  '11111111-1111-4111-8111-111111111111',
  'FS-IN-2345-6789-J',
  'IN',
  'smartphone',
  'OnePlus',
  '12R',
  NULL,
  '{}'::jsonb,
  '[]'::jsonb,
  'req-s3-1'
);

INSERT INTO public.access_grants (device_id, granted_by, grantee_type, grantee_id, scope, expires_at)
SELECT id, '11111111-1111-4111-8111-111111111111', 'user', '33333333-3333-4333-8333-333333333333',
       ARRAY['view_passport','view_repairs','create_repair'], timezone('utc', now()) + interval '4 hours'
FROM public.devices WHERE fixspin_id = 'FS-IN-2345-6789-J';

-- Create repair job
SELECT public.create_repair_job_tx(
  '33333333-3333-4333-8333-333333333333',
  (SELECT id FROM public.devices WHERE fixspin_id = 'FS-IN-2345-6789-J'),
  (SELECT id FROM public.access_grants LIMIT 1),
  'Cracked display glass and touch jitter',
  NULL,
  'req-s3-job'
);

-- 1. Illegal transition created -> completed rejected
SELECT throws_ok(
  $$SELECT public.transition_repair_job_tx(
    '33333333-3333-4333-8333-333333333333',
    (SELECT id FROM public.repair_jobs LIMIT 1),
    'complete',
    '{"summary":"Skip","workPerformed":"Skipped steps"}'::jsonb,
    'req-illegal'
  )$$,
  '22023',
  NULL,
  'Illegal transition created -> completed is rejected'
);

-- Progress through valid lifecycle
SELECT public.transition_repair_job_tx(
  '33333333-3333-4333-8333-333333333333',
  (SELECT id FROM public.repair_jobs LIMIT 1),
  'diagnose',
  '{"diagnosisNotes":"AMOLED assembly damaged; frame straight"}'::jsonb,
  'req-diag'
);

SELECT public.transition_repair_job_tx(
  '33333333-3333-4333-8333-333333333333',
  (SELECT id FROM public.repair_jobs LIMIT 1),
  'send_estimate',
  '{"laborAmountPaise":150000,"partsAmountPaise":850000,"lineItems":[{"description":"OEM Display","kind":"part","amountPaise":850000}]}'::jsonb,
  'req-est'
);

-- 2. Technician cannot approve own estimate
SELECT throws_ok(
  $$SELECT public.transition_repair_job_tx(
    '33333333-3333-4333-8333-333333333333',
    (SELECT id FROM public.repair_jobs LIMIT 1),
    'approve_estimate',
    jsonb_build_object('estimateId', (SELECT id FROM public.repair_estimates LIMIT 1)),
    'req-self-approve'
  )$$,
  '42501',
  NULL,
  'Technician cannot approve own estimate'
);

-- Owner approves, tech starts & completes
SELECT public.transition_repair_job_tx(
  '11111111-1111-4111-8111-111111111111',
  (SELECT id FROM public.repair_jobs LIMIT 1),
  'approve_estimate',
  jsonb_build_object('estimateId', (SELECT id FROM public.repair_estimates LIMIT 1)),
  'req-approve'
);

SELECT public.transition_repair_job_tx(
  '33333333-3333-4333-8333-333333333333',
  (SELECT id FROM public.repair_jobs LIMIT 1),
  'start_work',
  '{}'::jsonb,
  'req-start'
);

SELECT public.transition_repair_job_tx(
  '33333333-3333-4333-8333-333333333333',
  (SELECT id FROM public.repair_jobs LIMIT 1),
  'complete',
  '{"summary":"Replaced display assembly","workPerformed":"Installed OEM display and tested touch calibration"}'::jsonb,
  'req-complete'
);

-- 3. Finalized repair_records cannot be updated or deleted
SELECT throws_ok(
  $$UPDATE public.repair_records SET summary = 'Altered'$$,
  '42501',
  NULL,
  'Finalized repair_records blocks UPDATE'
);

SELECT throws_ok(
  $$DELETE FROM public.repair_records$$,
  '42501',
  NULL,
  'Finalized repair_records blocks DELETE'
);

-- 4. Sent estimate cannot be altered in place
SELECT throws_ok(
  $$UPDATE public.repair_estimates SET total_amount_paise = 100$$,
  '42501',
  NULL,
  'Approved/sent repair_estimates blocks price mutation'
);

-- 5. Amendment links cleanly to original record
SELECT ok(
  (SELECT public.submit_repair_amendment_tx(
    '33333333-3333-4333-8333-333333333333',
    (SELECT id FROM public.repair_records LIMIT 1),
    'Clarify display adhesive curing time',
    '{"workPerformed":{"from":"Installed OEM display","to":"Installed OEM display with 2h frame curing"}}'::jsonb,
    'req-amend'
  )) IS NOT NULL,
  'Amendment created linked to finalized repair record'
);

SELECT * FROM finish();
ROLLBACK;
