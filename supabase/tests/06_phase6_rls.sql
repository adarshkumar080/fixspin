-- pgTAP RLS & Aggregate Analytics Tests for Phase 6 (run via: supabase test db)
BEGIN;
SELECT plan(3);

INSERT INTO auth.users (id, email)
VALUES
  ('11111111-1111-4111-8111-111111111111', 'user1@fixspin.test'),
  ('22222222-2222-4222-8222-222222222222', 'user2@fixspin.test'),
  ('99999999-9999-4999-8999-999999999999', 'admin@fixspin.test')
ON CONFLICT (id) DO NOTHING;

UPDATE public.profiles SET role = 'platform_admin' WHERE id = '99999999-9999-4999-8999-999999999999';

INSERT INTO public.subscriptions (subject_type, subject_id, plan_code, status)
VALUES ('user', '11111111-1111-4111-8111-111111111111', 'customer_free', 'active');

SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claim.sub', '22222222-2222-4222-8222-222222222222', true);
SELECT set_config('request.jwt.claim.role', 'authenticated', true);

SELECT is((SELECT count(*)::int FROM public.subscriptions), 0, 'Other user cannot read another user subscription');

SELECT throws_ok(
  $$SELECT public.get_platform_aggregate_stats('22222222-2222-4222-8222-222222222222')$$,
  '42501',
  NULL,
  'Non-admin cannot call aggregate stats RPC'
);

RESET ROLE;

SELECT ok(
  (SELECT public.get_platform_aggregate_stats('99999999-9999-4999-8999-999999999999')) ? 'activeDevices',
  'Platform admin receives privacy-safe aggregate stats'
);

SELECT * FROM finish();
ROLLBACK;
