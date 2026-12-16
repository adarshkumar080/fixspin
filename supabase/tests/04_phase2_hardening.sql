-- pgTAP Hardening & Cross-Role Security Tests for Phase 2 (run via: supabase test db)
BEGIN;
SELECT plan(4);

INSERT INTO auth.users (id, email)
VALUES
  ('11111111-1111-4111-8111-111111111111', 'user1@fixspin.test'),
  ('22222222-2222-4222-8222-222222222222', 'user2@fixspin.test')
ON CONFLICT (id) DO NOTHING;

-- 1. rate_limits table is default-deny for authenticated users
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claim.sub', '11111111-1111-4111-8111-111111111111', true);
SELECT set_config('request.jwt.claim.role', 'authenticated', true);

SELECT is((SELECT count(*)::int FROM public.rate_limits), 0, 'Authenticated cannot read rate_limits');

RESET ROLE;

-- 2. check_rate_limit_db enforces threshold
SELECT ok(
  ((public.check_rate_limit_db('pgtap:test', 1, 60)) ->> 'allowed')::boolean = true,
  'First request allowed by DB rate limiter'
);
SELECT ok(
  ((public.check_rate_limit_db('pgtap:test', 1, 60)) ->> 'allowed')::boolean = false,
  'Second request blocked by DB rate limiter'
);

-- 3. Account anonymization sets display_name to Deleted user
SELECT ok(
  ((public.anonymize_account_tx('11111111-1111-4111-8111-111111111111', 'req-anon')) ->> 'anonymized')::boolean = true
  AND (SELECT display_name FROM public.profiles WHERE id = '11111111-1111-4111-8111-111111111111') = 'Deleted user',
  'Account anonymization clears profile PII to Deleted user'
);

SELECT * FROM finish();
ROLLBACK;
