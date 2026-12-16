-- pgTAP RLS & Access Control Tests for Slice 2 (run via: supabase test db)
BEGIN;
SELECT plan(6);

INSERT INTO auth.users (id, email)
VALUES
  ('11111111-1111-4111-8111-111111111111', 'owner@fixspin.test'),
  ('33333333-3333-4333-8333-333333333333', 'tech@fixspin.test'),
  ('44444444-4444-4444-8444-444444444444', 'shopadmin@fixspin.test')
ON CONFLICT (id) DO NOTHING;

UPDATE public.profiles SET role = 'technician' WHERE id = '33333333-3333-4333-8333-333333333333';
UPDATE public.profiles SET role = 'shop_admin' WHERE id = '44444444-4444-4444-8444-444444444444';

SELECT public.register_device_tx(
  '11111111-1111-4111-8111-111111111111',
  'FS-IN-2345-6789-J',
  'IN',
  'smartphone',
  'Apple',
  'iPhone 14',
  NULL,
  '{}'::jsonb,
  '[]'::jsonb,
  'req-s2-1'
);

SELECT public.create_business_tx(
  '44444444-4444-4444-8444-444444444444',
  'Metro Repair Lab',
  'Bengaluru',
  'IN',
  'req-s2-biz'
);

INSERT INTO public.business_members (business_id, user_id, member_role, status, invited_by, approved_by)
SELECT id, '33333333-3333-4333-8333-333333333333', 'technician', 'active',
       '44444444-4444-4444-8444-444444444444', '44444444-4444-4444-8444-444444444444'
FROM public.businesses WHERE name = 'Metro Repair Lab';

-- 1. Technician sees nothing without a grant
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claim.sub', '33333333-3333-4333-8333-333333333333', true);
SELECT set_config('request.jwt.claim.role', 'authenticated', true);

SELECT is((SELECT count(*)::int FROM public.devices), 0, 'Technician sees 0 devices without grant');

-- Issue user-scoped grant to technician
RESET ROLE;
INSERT INTO public.access_grants (device_id, granted_by, grantee_type, grantee_id, scope, expires_at)
SELECT id, '11111111-1111-4111-8111-111111111111', 'user', '33333333-3333-4333-8333-333333333333',
       ARRAY['view_passport','view_repairs'], timezone('utc', now()) + interval '2 hours'
FROM public.devices WHERE fixspin_id = 'FS-IN-2345-6789-J';

-- 2. Technician sees device with active user grant
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claim.sub', '33333333-3333-4333-8333-333333333333', true);
SELECT is((SELECT count(*)::int FROM public.devices), 1, 'Technician sees granted device');

-- 3. Shop admin does NOT see device when grant is only to the technician user
SELECT set_config('request.jwt.claim.sub', '44444444-4444-4444-8444-444444444444', true);
SELECT is((SELECT count(*)::int FROM public.devices), 0, 'Shop admin cannot see user-only granted device');

-- 4. Revoking takes effect immediately
RESET ROLE;
UPDATE public.access_grants SET revoked_at = timezone('utc', now());

SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claim.sub', '33333333-3333-4333-8333-333333333333', true);
SELECT is((SELECT count(*)::int FROM public.devices), 0, 'Revoked grant blocks technician immediately');

-- 5. Expired grant blocks access
RESET ROLE;
INSERT INTO public.access_grants (device_id, granted_by, grantee_type, grantee_id, scope, expires_at)
SELECT id, '11111111-1111-4111-8111-111111111111', 'user', '33333333-3333-4333-8333-333333333333',
       ARRAY['view_passport'], timezone('utc', now()) - interval '5 minutes'
FROM public.devices WHERE fixspin_id = 'FS-IN-2345-6789-J';

SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claim.sub', '33333333-3333-4333-8333-333333333333', true);
SELECT is((SELECT count(*)::int FROM public.devices), 0, 'Expired grant blocks technician');

-- 6. Business-scoped grant gives shop admin access
RESET ROLE;
INSERT INTO public.access_grants (device_id, granted_by, grantee_type, grantee_id, scope, expires_at)
SELECT d.id, '11111111-1111-4111-8111-111111111111', 'business', b.id,
       ARRAY['view_passport'], timezone('utc', now()) + interval '2 hours'
FROM public.devices d, public.businesses b
WHERE d.fixspin_id = 'FS-IN-2345-6789-J' AND b.name = 'Metro Repair Lab';

SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claim.sub', '44444444-4444-4444-8444-444444444444', true);
SELECT is((SELECT count(*)::int FROM public.devices), 1, 'Shop admin sees device when grant names the shop');

SELECT * FROM finish();
ROLLBACK;
