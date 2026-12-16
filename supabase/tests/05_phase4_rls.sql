-- pgTAP RLS & Transfer / Share Link Tests for Phase 4 (run via: supabase test db)
BEGIN;
SELECT plan(5);

INSERT INTO auth.users (id, email)
VALUES
  ('11111111-1111-4111-8111-111111111111', 'seller@fixspin.test'),
  ('22222222-2222-4222-8222-222222222222', 'buyer@fixspin.test')
ON CONFLICT (id) DO NOTHING;

SELECT public.register_device_tx(
  '11111111-1111-4111-8111-111111111111',
  'FS-IN-2345-6789-J',
  'IN',
  'smartphone',
  'Samsung',
  'Galaxy S24',
  NULL,
  '{}'::jsonb,
  '[]'::jsonb,
  'req-p4-1'
);

SELECT public.initiate_transfer_tx(
  '11111111-1111-4111-8111-111111111111',
  (SELECT id FROM public.devices WHERE fixspin_id = 'FS-IN-2345-6789-J'),
  'emailhash_buyer',
  'tokenhash_1',
  7,
  'req-p4-init'
);

-- 1. Wrong email cannot accept
SELECT throws_ok(
  $$SELECT public.accept_transfer_tx('22222222-2222-4222-8222-222222222222', 'tokenhash_1', 'wrong_hash', 'req-bad')$$,
  '42501',
  NULL,
  'Wrong recipient email hash is rejected'
);

-- 2. Buyer accepts transfer
SELECT ok(
  (SELECT public.accept_transfer_tx('22222222-2222-4222-8222-222222222222', 'tokenhash_1', 'emailhash_buyer', 'req-acc')) ->> 'transferId' IS NOT NULL,
  'Buyer accepts ownership transfer atomically'
);

-- 3. Seller loses future owner-level access immediately
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claim.sub', '11111111-1111-4111-8111-111111111111', true);
SELECT set_config('request.jwt.claim.role', 'authenticated', true);
SELECT is((SELECT count(*)::int FROM public.devices), 0, 'Prior owner loses device access after transfer');

-- 4. Buyer now owns the device
SELECT set_config('request.jwt.claim.sub', '22222222-2222-4222-8222-222222222222', true);
SELECT is((SELECT count(*)::int FROM public.devices), 1, 'New owner can read transferred device');

-- 5. New owner does not see prior owner ownership row
SELECT is((SELECT count(*)::int FROM public.device_ownerships), 1, 'New owner sees only their own ownership row');

SELECT * FROM finish();
ROLLBACK;
