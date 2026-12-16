-- ============================================================================
-- FixSpin — FICTIONAL LOCAL DEVELOPMENT SEED DATA ONLY
-- All names, emails, businesses, and device models below are 100% FICTIONAL.
-- Never run in production or treat as real customer records.
-- ============================================================================

DO $$
DECLARE
  v_customer_id uuid := 'a0000000-0000-4000-8000-000000000001';
  v_tech_id     uuid := 'a0000000-0000-4000-8000-000000000002';
  v_shop_id     uuid := 'a0000000-0000-4000-8000-000000000003';
  v_admin_id    uuid := 'a0000000-0000-4000-8000-000000000004';
  v_biz_id      uuid;
  v_device_id   uuid;
BEGIN
  -- Create fictional local auth users if auth.users exists
  INSERT INTO auth.users (id, email, raw_user_meta_data)
  VALUES
    (v_customer_id, 'fictional.customer@example.invalid', '{"display_name":"Fictional Customer"}'::jsonb),
    (v_tech_id,     'fictional.tech@example.invalid',     '{"display_name":"Fictional Technician"}'::jsonb),
    (v_shop_id,     'fictional.shopadmin@example.invalid','{"display_name":"Fictional Shop Admin"}'::jsonb),
    (v_admin_id,    'fictional.admin@example.invalid',    '{"display_name":"Fictional Platform Admin"}'::jsonb)
  ON CONFLICT (id) DO NOTHING;

  UPDATE public.profiles SET role = 'technician'     WHERE id = v_tech_id;
  UPDATE public.profiles SET role = 'shop_admin'     WHERE id = v_shop_id;
  UPDATE public.profiles SET role = 'platform_admin' WHERE id = v_admin_id;

  -- Fictional repair shop
  v_biz_id := public.create_business_tx(
    v_shop_id,
    'Fictional Sample Repair Studio',
    'Bengaluru',
    'IN',
    'seed-biz-1'
  );

  INSERT INTO public.business_members (business_id, user_id, member_role, status, invited_by, approved_by)
  VALUES (v_biz_id, v_tech_id, 'technician', 'active', v_shop_id, v_shop_id)
  ON CONFLICT (business_id, user_id) DO NOTHING;

  -- Fictional smartphone device
  v_device_id := public.register_device_tx(
    v_customer_id,
    'FS-IN-2345-6789-J',
    'IN',
    'smartphone',
    'FictionalPhoneCo',
    'Demo Model X1',
    'FP-X1-DEMO',
    '{"storage":"128 GB","color":"Slate"}'::jsonb,
    '[]'::jsonb,
    'seed-device-1'
  );
END;
$$;
