CREATE OR REPLACE FUNCTION public.guard_profile_role_change()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public
AS $$
DECLARE
  v_jwt_role text := coalesce(current_setting('request.jwt.claim.role', true), '');
  v_pg_role text := current_user;
BEGIN
  IF NEW.role IS DISTINCT FROM OLD.role THEN
    IF v_jwt_role = 'service_role'
       OR (v_pg_role IN ('postgres', 'supabase_admin') AND v_jwt_role <> 'authenticated')
       OR public.is_platform_admin(auth.uid())
       OR (
         current_setting('fixspin.shop_onboarding', true) = 'on'
         AND auth.uid() = NEW.id
         AND OLD.role = 'customer'
         AND NEW.role = 'shop_admin'
       ) THEN
      RETURN NEW;
    END IF;
    RAISE EXCEPTION 'FORBIDDEN: Only platform administrators may change user roles'
      USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END;
$$;

CREATE OR REPLACE FUNCTION public.onboard_shop_account_tx(
  p_actor_id uuid,
  p_name text,
  p_city text,
  p_region_code text,
  p_request_id text
)
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_role text;
  v_business_id uuid;
BEGIN
  IF auth.uid() IS DISTINCT FROM p_actor_id THEN
    RAISE EXCEPTION 'FORBIDDEN: Shop onboarding must belong to the authenticated user'
      USING ERRCODE = '42501';
  END IF;

  SELECT role INTO v_role
  FROM public.profiles
  WHERE id = p_actor_id
  FOR UPDATE;

  IF v_role IS NULL OR v_role NOT IN ('customer', 'shop_admin') THEN
    RAISE EXCEPTION 'FORBIDDEN: Account cannot create a shop'
      USING ERRCODE = '42501';
  END IF;

  SELECT id INTO v_business_id
  FROM public.businesses
  WHERE created_by = p_actor_id
  LIMIT 1;

  IF v_business_id IS NOT NULL THEN
    RETURN v_business_id;
  END IF;

  IF char_length(trim(p_name)) < 2 OR char_length(trim(p_name)) > 120
     OR (p_city IS NOT NULL AND char_length(trim(p_city)) > 120)
     OR upper(p_region_code) !~ '^[A-Z]{2}$' THEN
    RAISE EXCEPTION 'VALIDATION_ERROR: Invalid shop details'
      USING ERRCODE = '22023';
  END IF;

  PERFORM set_config('fixspin.shop_onboarding', 'on', true);
  UPDATE public.profiles SET role = 'shop_admin' WHERE id = p_actor_id;
  PERFORM set_config('fixspin.shop_onboarding', 'off', true);

  INSERT INTO public.businesses (name, city, region_code, created_by)
  VALUES (trim(p_name), nullif(trim(coalesce(p_city, '')), ''), upper(p_region_code), p_actor_id)
  RETURNING id INTO v_business_id;

  INSERT INTO public.business_members (
    business_id, user_id, member_role, status, invited_by, approved_by
  ) VALUES (
    v_business_id, p_actor_id, 'shop_admin', 'active', p_actor_id, p_actor_id
  );

  PERFORM public.write_audit_log(
    p_actor_id,
    'shop_admin',
    'business.created',
    'business',
    v_business_id::text,
    p_request_id,
    jsonb_build_object('name', trim(p_name), 'onboarding', true)
  );

  RETURN v_business_id;
END;
$$;

REVOKE ALL ON FUNCTION public.onboard_shop_account_tx(uuid, text, text, text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.onboard_shop_account_tx(uuid, text, text, text, text) TO authenticated;

CREATE TABLE public.razorpay_subscriptions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  subject_type text NOT NULL CHECK (subject_type IN ('user', 'business')),
  subject_id uuid NOT NULL,
  plan_code text NOT NULL CHECK (plan_code IN ('technician_pro', 'repair_business')),
  razorpay_subscription_id text NOT NULL UNIQUE,
  status text NOT NULL DEFAULT 'created',
  created_at timestamptz NOT NULL DEFAULT timezone('utc', now()),
  updated_at timestamptz NOT NULL DEFAULT timezone('utc', now()),
  UNIQUE (subject_type, subject_id, plan_code, razorpay_subscription_id)
);

CREATE INDEX idx_razorpay_subscriptions_subject
  ON public.razorpay_subscriptions(subject_type, subject_id);
CREATE UNIQUE INDEX idx_razorpay_subscriptions_one_current_plan
  ON public.razorpay_subscriptions(subject_type, subject_id, plan_code)
  WHERE status NOT IN ('cancelled', 'completed');
ALTER TABLE public.razorpay_subscriptions ENABLE ROW LEVEL SECURITY;

CREATE POLICY razorpay_subscriptions_select_subject_or_admin
  ON public.razorpay_subscriptions FOR SELECT
  TO authenticated
  USING (
    (subject_type = 'user' AND subject_id = auth.uid())
    OR (subject_type = 'business' AND public.is_active_shop_admin(subject_id, auth.uid()))
    OR public.is_platform_admin(auth.uid())
  );

CREATE TRIGGER trg_razorpay_subscriptions_updated_at
  BEFORE UPDATE ON public.razorpay_subscriptions
  FOR EACH ROW EXECUTE FUNCTION public.touch_updated_at();
