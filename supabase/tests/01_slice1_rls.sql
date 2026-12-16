-- pgTAP RLS & Data Integrity Tests for Slice 1 (run via: supabase test db)
BEGIN;
SELECT plan(8);

-- Seed two test users in auth.users
INSERT INTO auth.users (id, email)
VALUES
  ('11111111-1111-4111-8111-111111111111', 'alice@fixspin.test'),
  ('22222222-2222-4222-8222-222222222222', 'bob@fixspin.test')
ON CONFLICT (id) DO NOTHING;

-- Verify profiles created as customer
SELECT is(
  (SELECT role FROM public.profiles WHERE id = '11111111-1111-4111-8111-111111111111'),
  'customer',
  'Signup trigger creates customer profile'
);

-- Register device as Alice via transactional helper
SELECT public.register_device_tx(
  '11111111-1111-4111-8111-111111111111',
  'FS-IN-2345-6789-J',
  'IN',
  'smartphone',
  'Nothing',
  'Phone (2)',
  'A065',
  '{"storage":"256GB"}'::jsonb,
  '[{"identifierType":"imei","ciphertext":"enc","iv":"iv1","authTag":"tag1","keyVersion":"v1","hmacSha256":"abc","last4":"4321"}]'::jsonb,
  'req-slice1-test'
);

-- Act as Alice
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claim.sub', '11111111-1111-4111-8111-111111111111', true);
SELECT set_config('request.jwt.claim.role', 'authenticated', true);

SELECT is(
  (SELECT count(*)::int FROM public.devices WHERE fixspin_id = 'FS-IN-2345-6789-J'),
  1,
  'Customer A can read own registered device'
);

SELECT throws_ok(
  $$UPDATE public.profiles SET role = 'platform_admin' WHERE id = '11111111-1111-4111-8111-111111111111'$$,
  '42501',
  NULL,
  'Customer A cannot self-escalate role'
);

-- Act as Bob (second customer)
SELECT set_config('request.jwt.claim.sub', '22222222-2222-4222-8222-222222222222', true);

SELECT is(
  (SELECT count(*)::int FROM public.devices WHERE fixspin_id = 'FS-IN-2345-6789-J'),
  0,
  'Customer B cannot read Customer A device'
);

SELECT is(
  (SELECT count(*)::int FROM public.device_identifiers),
  0,
  'Customer B cannot read Customer A identifiers'
);

SELECT is(
  (SELECT count(*)::int FROM public.device_ownerships),
  0,
  'Customer B cannot read Customer A ownership rows'
);

-- Reset to postgres to verify append-only audit log and unique active owner constraint
RESET ROLE;

SELECT throws_ok(
  $$DELETE FROM public.audit_logs$$,
  '42501',
  NULL,
  'audit_logs blocks DELETE via append-only trigger'
);

SELECT throws_ok(
  $$INSERT INTO public.device_ownerships (device_id, owner_id, acquisition_type)
    SELECT id, '22222222-2222-4222-8222-222222222222', 'manual_registration'
    FROM public.devices WHERE fixspin_id = 'FS-IN-2345-6789-J'$$,
  '23505',
  NULL,
  'Partial unique index rejects second concurrent active owner'
);

SELECT * FROM finish();
ROLLBACK;
