-- ============================================================================
-- FixSpin — Phase 2 Migration: Hardening, DB Rate Limiter & Account Anonymization
-- ============================================================================

-- ----------------------------------------------------------------------------
-- 1. rate_limits (DB-backed fallback rate limiter for multi-instance safety)
-- ----------------------------------------------------------------------------
CREATE TABLE public.rate_limits (
  bucket_key text PRIMARY KEY,
  count integer NOT NULL CHECK (count >= 0),
  window_reset_at timestamptz NOT NULL
);

ALTER TABLE public.rate_limits ENABLE ROW LEVEL SECURITY;
-- Default-deny: no direct SELECT/INSERT/UPDATE/DELETE policies for anon/authenticated.
-- Accessed solely via SECURITY DEFINER function below or service_role.

CREATE OR REPLACE FUNCTION public.check_rate_limit_db(
  p_bucket_key text,
  p_limit integer,
  p_window_seconds integer
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_now timestamptz := timezone('utc', now());
  v_row public.rate_limits%ROWTYPE;
  v_new_reset timestamptz := v_now + make_interval(secs => greatest(1, p_window_seconds));
BEGIN
  INSERT INTO public.rate_limits (bucket_key, count, window_reset_at)
  VALUES (p_bucket_key, 1, v_new_reset)
  ON CONFLICT (bucket_key) DO UPDATE
    SET count = CASE
          WHEN public.rate_limits.window_reset_at <= v_now THEN 1
          ELSE public.rate_limits.count + 1
        END,
        window_reset_at = CASE
          WHEN public.rate_limits.window_reset_at <= v_now THEN v_new_reset
          ELSE public.rate_limits.window_reset_at
        END
  RETURNING * INTO v_row;

  RETURN jsonb_build_object(
    'allowed', v_row.count <= p_limit,
    'remaining', greatest(0, p_limit - v_row.count),
    'resetAtIso', to_char(v_row.window_reset_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"')
  );
END;
$$;

-- ----------------------------------------------------------------------------
-- 2. Account Anonymization / Deletion (§4 Retention Policy)
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.anonymize_account_tx(
  p_actor_id uuid,
  p_request_id text
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_profile public.profiles%ROWTYPE;
  v_now timestamptz := timezone('utc', now());
  v_open_disputes integer;
BEGIN
  SELECT * INTO v_profile FROM public.profiles WHERE id = p_actor_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'NOT_FOUND_OR_DENIED' USING ERRCODE = 'P0002';
  END IF;

  IF v_profile.is_anonymized THEN
    RETURN jsonb_build_object('anonymized', true, 'alreadyAnonymized', true);
  END IF;

  SELECT count(*)::integer INTO v_open_disputes
  FROM public.disputes
  WHERE opened_by = p_actor_id AND status IN ('open', 'under_review');

  IF v_open_disputes > 0 THEN
    RAISE EXCEPTION 'CONFLICT: Resolve open disputes before deleting your account'
      USING ERRCODE = '23514';
  END IF;

  -- Revoke all active access codes and grants issued by or to this user
  UPDATE public.access_codes
  SET revoked_at = v_now
  WHERE issued_by = p_actor_id AND revoked_at IS NULL;

  UPDATE public.access_grants
  SET revoked_at = v_now,
      revoked_by = p_actor_id
  WHERE (granted_by = p_actor_id OR (grantee_type = 'user' AND grantee_id = p_actor_id))
    AND revoked_at IS NULL;

  -- Remove active business memberships PII linkage by marking removed
  UPDATE public.business_members
  SET status = 'removed'
  WHERE user_id = p_actor_id AND status IN ('invited', 'active');

  -- Anonymize personal profile details while preserving repair_records integrity
  UPDATE public.profiles
  SET display_name = 'Deleted user',
      phone_masked = NULL,
      is_anonymized = true,
      deleted_at = v_now
  WHERE id = p_actor_id;

  PERFORM public.write_audit_log(
    p_actor_id,
    v_profile.role,
    'account.anonymized',
    'profile',
    p_actor_id::text,
    p_request_id,
    jsonb_build_object('retained_repair_integrity', true)
  );

  RETURN jsonb_build_object('anonymized', true, 'alreadyAnonymized', false, 'deletedAt', v_now);
END;
$$;
