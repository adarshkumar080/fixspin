-- ============================================================================
-- FixSpin — Phase 4 Migration: Ownership Transfers & Scoped Share Links
-- ============================================================================

-- ----------------------------------------------------------------------------
-- 1. ownership_transfers
-- ----------------------------------------------------------------------------
CREATE TABLE public.ownership_transfers (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  device_id uuid NOT NULL REFERENCES public.devices(id) ON DELETE CASCADE,
  from_owner_id uuid NOT NULL REFERENCES public.profiles(id),
  to_email_hash text NOT NULL,
  to_user_id uuid REFERENCES public.profiles(id),
  token_hash text NOT NULL UNIQUE,
  status text NOT NULL DEFAULT 'pending'
    CHECK (status IN ('pending', 'accepted', 'expired', 'cancelled', 'disputed')),
  expires_at timestamptz NOT NULL,
  completed_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT timezone('utc', now())
);

CREATE UNIQUE INDEX uidx_ownership_transfers_pending
  ON public.ownership_transfers(device_id)
  WHERE status = 'pending';

CREATE INDEX idx_ownership_transfers_device ON public.ownership_transfers(device_id, status);
CREATE INDEX idx_ownership_transfers_from ON public.ownership_transfers(from_owner_id, status);

ALTER TABLE public.ownership_transfers ENABLE ROW LEVEL SECURITY;

CREATE POLICY ownership_transfers_select_parties
  ON public.ownership_transfers FOR SELECT
  TO authenticated
  USING (
    from_owner_id = auth.uid()
    OR to_user_id = auth.uid()
    OR public.is_platform_admin(auth.uid())
  );

-- ----------------------------------------------------------------------------
-- 2. share_links (scoped, expiring, revocable public/recipient passport links)
-- ----------------------------------------------------------------------------
CREATE TABLE public.share_links (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  device_id uuid NOT NULL REFERENCES public.devices(id) ON DELETE CASCADE,
  created_by uuid NOT NULL REFERENCES public.profiles(id),
  token_hash text NOT NULL UNIQUE,
  scope text[] NOT NULL
    CHECK (
      cardinality(scope) >= 1
      AND scope <@ ARRAY['view_passport', 'view_repairs']::text[]
    ),
  expires_at timestamptz NOT NULL,
  revoked_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT timezone('utc', now())
);

CREATE INDEX idx_share_links_device ON public.share_links(device_id, revoked_at);
ALTER TABLE public.share_links ENABLE ROW LEVEL SECURITY;

CREATE POLICY share_links_select_owner_or_admin
  ON public.share_links FOR SELECT
  TO authenticated
  USING (
    public.is_current_device_owner(device_id, auth.uid())
    OR public.is_platform_admin(auth.uid())
  );

CREATE POLICY share_links_insert_owner
  ON public.share_links FOR INSERT
  TO authenticated
  WITH CHECK (
    created_by = auth.uid()
    AND public.is_current_device_owner(device_id, auth.uid())
  );

CREATE POLICY share_links_update_revoke
  ON public.share_links FOR UPDATE
  TO authenticated
  USING (
    public.is_current_device_owner(device_id, auth.uid())
    OR public.is_platform_admin(auth.uid())
  )
  WITH CHECK (
    public.is_current_device_owner(device_id, auth.uid())
    OR public.is_platform_admin(auth.uid())
  );

-- Tighten can_view_repair_job so prior owners do NOT see repairs opened AFTER transfer
CREATE OR REPLACE FUNCTION public.can_view_repair_job(p_job_id uuid, p_uid uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT EXISTS (
    SELECT 1
    FROM public.repair_jobs rj
    WHERE rj.id = p_job_id
      AND (
        public.is_current_device_owner(rj.device_id, p_uid)
        OR (
          rj.customer_id = p_uid
          AND EXISTS (
            SELECT 1 FROM public.device_ownerships o
            WHERE o.device_id = rj.device_id
              AND o.owner_id = p_uid
              AND o.started_at <= rj.created_at
              AND (o.ended_at IS NULL OR rj.created_at <= o.ended_at)
          )
        )
        OR rj.technician_id = p_uid
        OR (rj.business_id IS NOT NULL AND public.is_active_business_member(rj.business_id, p_uid))
        OR public.has_active_device_grant(rj.device_id, p_uid, 'view_repairs')
        OR public.is_platform_admin(p_uid)
      )
  );
$$;

-- ----------------------------------------------------------------------------
-- 3. Transactional Transfer Lifecycle & Share Link Resolution
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.initiate_transfer_tx(
  p_actor_id uuid,
  p_device_id uuid,
  p_to_email_hash text,
  p_token_hash text,
  p_expiry_days integer,
  p_request_id text
)
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_actor_role text;
  v_transfer_id uuid;
  v_now timestamptz := timezone('utc', now());
  v_days integer := greatest(1, least(coalesce(p_expiry_days, 7), 30));
BEGIN
  IF NOT public.is_current_device_owner(p_device_id, p_actor_id) THEN
    RAISE EXCEPTION 'FORBIDDEN: Only current owner may initiate a transfer' USING ERRCODE = '42501';
  END IF;

  -- Expire any stale pending transfers past expires_at before inserting
  UPDATE public.ownership_transfers
  SET status = 'expired'
  WHERE device_id = p_device_id
    AND status = 'pending'
    AND expires_at <= v_now;

  SELECT role INTO v_actor_role FROM public.profiles WHERE id = p_actor_id;

  INSERT INTO public.ownership_transfers (
    device_id, from_owner_id, to_email_hash, token_hash, status, expires_at
  ) VALUES (
    p_device_id,
    p_actor_id,
    p_to_email_hash,
    p_token_hash,
    'pending',
    v_now + make_interval(days => v_days)
  )
  RETURNING id INTO v_transfer_id;

  PERFORM public.write_audit_log(
    p_actor_id,
    v_actor_role,
    'transfer.initiated',
    'ownership_transfer',
    v_transfer_id::text,
    p_request_id,
    jsonb_build_object('device_id', p_device_id, 'expires_days', v_days)
  );

  RETURN v_transfer_id;
END;
$$;

CREATE OR REPLACE FUNCTION public.accept_transfer_tx(
  p_actor_id uuid,
  p_token_hash text,
  p_actor_email_hash text,
  p_request_id text
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_actor_role text;
  v_transfer public.ownership_transfers%ROWTYPE;
  v_now timestamptz := timezone('utc', now());
BEGIN
  SELECT role INTO v_actor_role FROM public.profiles WHERE id = p_actor_id;
  IF v_actor_role IS NULL OR v_actor_role <> 'customer' THEN
    RAISE EXCEPTION 'FORBIDDEN: Only customer accounts may accept device ownership'
      USING ERRCODE = '42501';
  END IF;

  SELECT * INTO v_transfer
  FROM public.ownership_transfers
  WHERE token_hash = p_token_hash
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'NOT_FOUND_OR_DENIED' USING ERRCODE = 'P0002';
  END IF;

  IF v_transfer.status <> 'pending' THEN
    RAISE EXCEPTION 'CONFLICT: Transfer is no longer pending' USING ERRCODE = '22023';
  END IF;

  IF v_transfer.expires_at <= v_now THEN
    UPDATE public.ownership_transfers SET status = 'expired' WHERE id = v_transfer.id;
    RAISE EXCEPTION 'CONFLICT: Transfer invitation has expired' USING ERRCODE = '22023';
  END IF;

  IF v_transfer.from_owner_id = p_actor_id THEN
    RAISE EXCEPTION 'FORBIDDEN: Cannot transfer device to yourself' USING ERRCODE = '42501';
  END IF;

  IF v_transfer.to_email_hash <> p_actor_email_hash THEN
    RAISE EXCEPTION 'FORBIDDEN: Transfer invitation is addressed to another email'
      USING ERRCODE = '42501';
  END IF;

  -- Close prior owner tenure & open new owner tenure atomically (§5.5)
  UPDATE public.device_ownerships
  SET ended_at = v_now
  WHERE device_id = v_transfer.device_id
    AND ended_at IS NULL;

  INSERT INTO public.device_ownerships (
    device_id, owner_id, acquisition_type, started_at
  ) VALUES (
    v_transfer.device_id, p_actor_id, 'transfer', v_now
  );

  -- Revoke ALL prior owner's active access codes, access grants, and share links
  UPDATE public.access_codes
  SET revoked_at = v_now
  WHERE device_id = v_transfer.device_id AND revoked_at IS NULL;

  UPDATE public.access_grants
  SET revoked_at = v_now,
      revoked_by = p_actor_id
  WHERE device_id = v_transfer.device_id AND revoked_at IS NULL;

  UPDATE public.share_links
  SET revoked_at = v_now
  WHERE device_id = v_transfer.device_id AND revoked_at IS NULL;

  UPDATE public.ownership_transfers
  SET status = 'accepted',
      to_user_id = p_actor_id,
      completed_at = v_now
  WHERE id = v_transfer.id;

  UPDATE public.devices
  SET status = 'active'
  WHERE id = v_transfer.device_id;

  PERFORM public.write_audit_log(
    p_actor_id,
    v_actor_role,
    'transfer.accepted',
    'ownership_transfer',
    v_transfer.id::text,
    p_request_id,
    jsonb_build_object('device_id', v_transfer.device_id)
  );

  RETURN jsonb_build_object('transferId', v_transfer.id, 'deviceId', v_transfer.device_id);
END;
$$;

CREATE OR REPLACE FUNCTION public.cancel_or_dispute_transfer_tx(
  p_actor_id uuid,
  p_transfer_id uuid,
  p_action text,
  p_reason text,
  p_request_id text
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_actor_role text;
  v_transfer public.ownership_transfers%ROWTYPE;
  v_now timestamptz := timezone('utc', now());
BEGIN
  SELECT role INTO v_actor_role FROM public.profiles WHERE id = p_actor_id;
  SELECT * INTO v_transfer FROM public.ownership_transfers WHERE id = p_transfer_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'NOT_FOUND_OR_DENIED' USING ERRCODE = 'P0002';
  END IF;

  IF p_action = 'cancel' THEN
    IF v_transfer.from_owner_id <> p_actor_id AND v_actor_role <> 'platform_admin' THEN
      RAISE EXCEPTION 'FORBIDDEN' USING ERRCODE = '42501';
    END IF;
    IF v_transfer.status <> 'pending' THEN
      RAISE EXCEPTION 'CONFLICT: Only pending transfers can be cancelled' USING ERRCODE = '22023';
    END IF;
    UPDATE public.ownership_transfers SET status = 'cancelled' WHERE id = p_transfer_id;

  ELSIF p_action = 'dispute' THEN
    IF v_transfer.from_owner_id <> p_actor_id
       AND v_transfer.to_user_id IS DISTINCT FROM p_actor_id
       AND v_actor_role <> 'platform_admin' THEN
      RAISE EXCEPTION 'FORBIDDEN' USING ERRCODE = '42501';
    END IF;
    UPDATE public.ownership_transfers SET status = 'disputed' WHERE id = p_transfer_id;
    UPDATE public.devices SET status = 'disputed' WHERE id = v_transfer.device_id;
    INSERT INTO public.disputes (device_id, opened_by, reason)
    VALUES (v_transfer.device_id, p_actor_id, trim(coalesce(p_reason, 'Transfer disputed')));
  ELSE
    RAISE EXCEPTION 'VALIDATION_ERROR: Invalid transfer action' USING ERRCODE = '22023';
  END IF;

  PERFORM public.write_audit_log(
    p_actor_id,
    v_actor_role,
    'transfer.' || p_action,
    'ownership_transfer',
    p_transfer_id::text,
    p_request_id,
    jsonb_build_object('device_id', v_transfer.device_id)
  );

  RETURN jsonb_build_object('transferId', p_transfer_id, 'action', p_action, 'at', v_now);
END;
$$;

-- Public/recipient masked passport resolution for share_links (NEVER returns PII)
CREATE OR REPLACE FUNCTION public.resolve_share_link_tx(p_token_hash text)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_link public.share_links%ROWTYPE;
  v_device public.devices%ROWTYPE;
  v_identifiers jsonb;
  v_repairs jsonb := '[]'::jsonb;
  v_now timestamptz := timezone('utc', now());
BEGIN
  SELECT * INTO v_link
  FROM public.share_links
  WHERE token_hash = p_token_hash
    AND revoked_at IS NULL
    AND expires_at > v_now;

  IF NOT FOUND THEN
    RETURN NULL;
  END IF;

  SELECT * INTO v_device FROM public.devices WHERE id = v_link.device_id;
  IF NOT FOUND THEN
    RETURN NULL;
  END IF;

  SELECT coalesce(jsonb_agg(jsonb_build_object(
    'identifierType', identifier_type,
    'last4', last4
  )), '[]'::jsonb)
  INTO v_identifiers
  FROM public.device_identifiers
  WHERE device_id = v_device.id;

  IF 'view_repairs' = ANY(v_link.scope) THEN
    SELECT coalesce(jsonb_agg(jsonb_build_object(
      'summary', rr.summary,
      'workPerformed', rr.work_performed,
      'totalAmountPaise', rr.total_amount_paise,
      'currency', rr.currency,
      'finalizedAt', rr.finalized_at
    ) ORDER BY rr.finalized_at DESC), '[]'::jsonb)
    INTO v_repairs
    FROM public.repair_records rr
    WHERE rr.device_id = v_device.id;
  END IF;

  RETURN jsonb_build_object(
    'fixspinId', v_device.fixspin_id,
    'category', v_device.category,
    'brand', v_device.brand,
    'model', v_device.model,
    'modelNumber', v_device.model_number,
    'status', v_device.status,
    'verificationState', v_device.verification_state,
    'scope', to_jsonb(v_link.scope),
    'expiresAt', v_link.expires_at,
    'identifiers', v_identifiers,
    'repairs', v_repairs
  );
END;
$$;
