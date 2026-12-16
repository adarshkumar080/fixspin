-- ============================================================================
-- FixSpin — Phase 6 Migration: Subscriptions (Unbilled Schema) &
-- Privacy-Safe Aggregate Analytics
-- ============================================================================

-- ----------------------------------------------------------------------------
-- 1. subscriptions (unbilled tier tracking; payment gateway unconfigured)
-- ----------------------------------------------------------------------------
CREATE TABLE public.subscriptions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  subject_type text NOT NULL CHECK (subject_type IN ('user', 'business')),
  subject_id uuid NOT NULL,
  plan_code text NOT NULL DEFAULT 'customer_free'
    CHECK (plan_code IN ('customer_free', 'technician_pro', 'repair_business', 'enterprise')),
  status text NOT NULL DEFAULT 'inactive'
    CHECK (status IN ('inactive', 'trialing', 'active', 'past_due', 'cancelled')),
  current_period_end timestamptz,
  created_at timestamptz NOT NULL DEFAULT timezone('utc', now()),
  updated_at timestamptz NOT NULL DEFAULT timezone('utc', now()),
  UNIQUE (subject_type, subject_id)
);

CREATE INDEX idx_subscriptions_subject ON public.subscriptions(subject_type, subject_id);
ALTER TABLE public.subscriptions ENABLE ROW LEVEL SECURITY;

CREATE TRIGGER trg_subscriptions_updated_at
  BEFORE UPDATE ON public.subscriptions
  FOR EACH ROW EXECUTE FUNCTION public.touch_updated_at();

CREATE POLICY subscriptions_select_subject_or_admin
  ON public.subscriptions FOR SELECT
  TO authenticated
  USING (
    (subject_type = 'user' AND subject_id = auth.uid())
    OR (subject_type = 'business' AND public.is_active_shop_admin(subject_id, auth.uid()))
    OR public.is_platform_admin(auth.uid())
  );

-- ----------------------------------------------------------------------------
-- 2. Privacy-Safe Aggregate Analytics RPC (platform_admin only; zero PII)
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.get_platform_aggregate_stats(p_actor_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_devices integer;
  v_repairs integer;
  v_open_disputes integer;
  v_by_category jsonb;
BEGIN
  IF NOT public.is_platform_admin(p_actor_id) THEN
    RAISE EXCEPTION 'FORBIDDEN: Aggregate analytics restricted to platform administrators'
      USING ERRCODE = '42501';
  END IF;

  SELECT count(*)::integer INTO v_devices FROM public.devices WHERE status = 'active';
  SELECT count(*)::integer INTO v_repairs FROM public.repair_records;
  SELECT count(*)::integer INTO v_open_disputes FROM public.disputes WHERE status IN ('open', 'under_review');

  SELECT coalesce(jsonb_object_agg(category, cnt), '{}'::jsonb)
  INTO v_by_category
  FROM (
    SELECT category, count(*)::integer AS cnt
    FROM public.devices
    GROUP BY category
  ) s;

  RETURN jsonb_build_object(
    'activeDevices', v_devices,
    'finalizedRepairs', v_repairs,
    'openDisputes', v_open_disputes,
    'devicesByCategory', v_by_category
  );
END;
$$;
