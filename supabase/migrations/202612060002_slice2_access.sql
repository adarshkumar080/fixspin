-- ============================================================================
-- FixSpin — Slice 2 Migration: Businesses, Members, Access Codes,
-- Scoped Expiring Access Grants & Device Lookup
-- ============================================================================

-- ----------------------------------------------------------------------------
-- 1. businesses
-- ----------------------------------------------------------------------------
CREATE TABLE public.businesses (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name text NOT NULL CHECK (char_length(trim(name)) >= 2),
  city text,
  region_code text NOT NULL DEFAULT 'IN' CHECK (region_code ~ '^[A-Z]{2}$'),
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'suspended')),
  created_by uuid NOT NULL REFERENCES public.profiles(id),
  created_at timestamptz NOT NULL DEFAULT timezone('utc', now()),
  updated_at timestamptz NOT NULL DEFAULT timezone('utc', now())
);

CREATE INDEX idx_businesses_created_by ON public.businesses(created_by);
ALTER TABLE public.businesses ENABLE ROW LEVEL SECURITY;

CREATE TRIGGER trg_businesses_updated_at
  BEFORE UPDATE ON public.businesses
  FOR EACH ROW EXECUTE FUNCTION public.touch_updated_at();

-- ----------------------------------------------------------------------------
-- 2. business_members
-- ----------------------------------------------------------------------------
CREATE TABLE public.business_members (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id uuid NOT NULL REFERENCES public.businesses(id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  member_role text NOT NULL CHECK (member_role IN ('technician', 'shop_admin')),
  status text NOT NULL DEFAULT 'invited'
    CHECK (status IN ('invited', 'active', 'suspended', 'removed')),
  invited_by uuid REFERENCES public.profiles(id),
  approved_by uuid REFERENCES public.profiles(id),
  created_at timestamptz NOT NULL DEFAULT timezone('utc', now()),
  updated_at timestamptz NOT NULL DEFAULT timezone('utc', now()),
  UNIQUE (business_id, user_id)
);

CREATE INDEX idx_business_members_user ON public.business_members(user_id, status);
CREATE INDEX idx_business_members_business ON public.business_members(business_id, status);

ALTER TABLE public.business_members ENABLE ROW LEVEL SECURITY;

CREATE TRIGGER trg_business_members_updated_at
  BEFORE UPDATE ON public.business_members
  FOR EACH ROW EXECUTE FUNCTION public.touch_updated_at();

-- Helpers for shop membership (SECURITY DEFINER to avoid recursive RLS)
CREATE OR REPLACE FUNCTION public.is_active_business_member(p_business_id uuid, p_uid uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT EXISTS (
    SELECT 1
    FROM public.business_members bm
    JOIN public.businesses b ON b.id = bm.business_id
    WHERE bm.business_id = p_business_id
      AND bm.user_id = p_uid
      AND bm.status = 'active'
      AND b.status = 'active'
  );
$$;

CREATE OR REPLACE FUNCTION public.is_active_shop_admin(p_business_id uuid, p_uid uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT EXISTS (
    SELECT 1
    FROM public.business_members bm
    JOIN public.businesses b ON b.id = bm.business_id
    WHERE bm.business_id = p_business_id
      AND bm.user_id = p_uid
      AND bm.member_role = 'shop_admin'
      AND bm.status = 'active'
      AND b.status = 'active'
  );
$$;

-- Businesses RLS
CREATE POLICY businesses_select_member_or_admin
  ON public.businesses FOR SELECT
  TO authenticated
  USING (
    public.is_active_business_member(id, auth.uid())
    OR created_by = auth.uid()
    OR public.is_platform_admin(auth.uid())
  );

CREATE POLICY businesses_update_shop_admin
  ON public.businesses FOR UPDATE
  TO authenticated
  USING (
    public.is_active_shop_admin(id, auth.uid())
    OR public.is_platform_admin(auth.uid())
  )
  WITH CHECK (
    public.is_active_shop_admin(id, auth.uid())
    OR public.is_platform_admin(auth.uid())
  );

-- Business members RLS
CREATE POLICY business_members_select_own_or_shop_admin
  ON public.business_members FOR SELECT
  TO authenticated
  USING (
    user_id = auth.uid()
    OR public.is_active_shop_admin(business_id, auth.uid())
    OR public.is_platform_admin(auth.uid())
  );

CREATE POLICY business_members_insert_shop_admin
  ON public.business_members FOR INSERT
  TO authenticated
  WITH CHECK (
    public.is_active_shop_admin(business_id, auth.uid())
    OR public.is_platform_admin(auth.uid())
  );

CREATE POLICY business_members_update_shop_admin_or_accept
  ON public.business_members FOR UPDATE
  TO authenticated
  USING (
    public.is_active_shop_admin(business_id, auth.uid())
    OR public.is_platform_admin(auth.uid())
  )
  WITH CHECK (
    public.is_active_shop_admin(business_id, auth.uid())
    OR public.is_platform_admin(auth.uid())
  );

-- Shop admins may view basic display profiles of their shop members
CREATE POLICY profiles_select_shop_colleagues
  ON public.profiles FOR SELECT
  TO authenticated
  USING (
    EXISTS (
      SELECT 1
      FROM public.business_members bm_target
      JOIN public.business_members bm_actor ON bm_actor.business_id = bm_target.business_id
      WHERE bm_target.user_id = profiles.id
        AND bm_actor.user_id = auth.uid()
        AND bm_actor.member_role = 'shop_admin'
        AND bm_actor.status = 'active'
    )
  );

-- ----------------------------------------------------------------------------
-- 3. access_codes (owner-issued short-lived lookup codes)
-- ----------------------------------------------------------------------------
CREATE TABLE public.access_codes (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  device_id uuid NOT NULL REFERENCES public.devices(id) ON DELETE CASCADE,
  issued_by uuid NOT NULL REFERENCES public.profiles(id),
  code_hash text NOT NULL,
  intended_scope text[] NOT NULL DEFAULT ARRAY['view_passport', 'view_repairs']::text[]
    CHECK (intended_scope <@ ARRAY['view_passport', 'view_repairs', 'create_repair']::text[]),
  expires_at timestamptz NOT NULL,
  used_at timestamptz,
  used_by uuid REFERENCES public.profiles(id),
  revoked_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT timezone('utc', now())
);

CREATE INDEX idx_access_codes_device ON public.access_codes(device_id, expires_at);

ALTER TABLE public.access_codes ENABLE ROW LEVEL SECURITY;

-- Technicians never query access_codes directly (validated server-side via SECURITY DEFINER RPC)
CREATE POLICY access_codes_select_owner
  ON public.access_codes FOR SELECT
  TO authenticated
  USING (
    public.is_current_device_owner(device_id, auth.uid())
    OR public.is_platform_admin(auth.uid())
  );

CREATE POLICY access_codes_insert_owner
  ON public.access_codes FOR INSERT
  TO authenticated
  WITH CHECK (
    issued_by = auth.uid()
    AND public.is_current_device_owner(device_id, auth.uid())
  );

CREATE POLICY access_codes_update_owner_revoke
  ON public.access_codes FOR UPDATE
  TO authenticated
  USING (public.is_current_device_owner(device_id, auth.uid()))
  WITH CHECK (public.is_current_device_owner(device_id, auth.uid()));

-- ----------------------------------------------------------------------------
-- 4. access_grants (scoped, expiring, revocable grants)
-- ----------------------------------------------------------------------------
CREATE TABLE public.access_grants (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  device_id uuid NOT NULL REFERENCES public.devices(id) ON DELETE CASCADE,
  granted_by uuid NOT NULL REFERENCES public.profiles(id),
  grantee_type text NOT NULL CHECK (grantee_type IN ('user', 'business')),
  grantee_id uuid NOT NULL,
  scope text[] NOT NULL
    CHECK (
      cardinality(scope) >= 1
      AND scope <@ ARRAY['view_passport', 'view_repairs', 'create_repair']::text[]
    ),
  expires_at timestamptz NOT NULL,
  revoked_at timestamptz,
  revoked_by uuid REFERENCES public.profiles(id),
  created_at timestamptz NOT NULL DEFAULT timezone('utc', now())
);

CREATE INDEX idx_access_grants_lookup
  ON public.access_grants(device_id, grantee_type, grantee_id, revoked_at, expires_at);
CREATE INDEX idx_access_grants_grantee
  ON public.access_grants(grantee_type, grantee_id);

ALTER TABLE public.access_grants ENABLE ROW LEVEL SECURITY;

-- Crucial §3 enforcement:
-- A shop admin does NOT see a 'user' grant issued only to a technician.
-- Business grants are visible only to active members of that business.
CREATE POLICY access_grants_select_owner_or_grantee
  ON public.access_grants FOR SELECT
  TO authenticated
  USING (
    public.is_current_device_owner(device_id, auth.uid())
    OR (grantee_type = 'user' AND grantee_id = auth.uid())
    OR (
      grantee_type = 'business'
      AND public.is_active_business_member(grantee_id, auth.uid())
    )
    OR public.is_platform_admin(auth.uid())
  );

CREATE POLICY access_grants_insert_owner
  ON public.access_grants FOR INSERT
  TO authenticated
  WITH CHECK (
    granted_by = auth.uid()
    AND public.is_current_device_owner(device_id, auth.uid())
  );

CREATE POLICY access_grants_update_owner_or_admin_revoke
  ON public.access_grants FOR UPDATE
  TO authenticated
  USING (
    public.is_current_device_owner(device_id, auth.uid())
    OR public.is_platform_admin(auth.uid())
  )
  WITH CHECK (
    public.is_current_device_owner(device_id, auth.uid())
    OR public.is_platform_admin(auth.uid())
  );

-- Authoritative RLS helper checking active, unrevoked, scoped grant
CREATE OR REPLACE FUNCTION public.has_active_device_grant(
  p_device_id uuid,
  p_uid uuid,
  p_required_scope text
)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT EXISTS (
    SELECT 1
    FROM public.access_grants g
    WHERE g.device_id = p_device_id
      AND g.revoked_at IS NULL
      AND g.expires_at > timezone('utc', now())
      AND p_required_scope = ANY(g.scope)
      AND (
        (g.grantee_type = 'user' AND g.grantee_id = p_uid)
        OR (
          g.grantee_type = 'business'
          AND public.is_active_business_member(g.grantee_id, p_uid)
        )
      )
  );
$$;

-- Extend Slice 1 SELECT policies on devices, device_identifiers, and attachments
-- to allow scoped, non-expired, unrevoked grant reads
CREATE POLICY devices_select_granted
  ON public.devices FOR SELECT
  TO authenticated
  USING (public.has_active_device_grant(id, auth.uid(), 'view_passport'));

CREATE POLICY device_identifiers_select_granted
  ON public.device_identifiers FOR SELECT
  TO authenticated
  USING (public.has_active_device_grant(device_id, auth.uid(), 'view_passport'));

CREATE POLICY attachments_select_granted
  ON public.attachments FOR SELECT
  TO authenticated
  USING (
    device_id IS NOT NULL
    AND (
      public.has_active_device_grant(device_id, auth.uid(), 'view_passport')
      OR public.has_active_device_grant(device_id, auth.uid(), 'view_repairs')
    )
  );

-- ----------------------------------------------------------------------------
-- 5. Transactional Access Code Redemption & Business Creation
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.create_business_tx(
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
  SELECT role INTO v_role FROM public.profiles WHERE id = p_actor_id;
  IF v_role IS NULL OR v_role NOT IN ('shop_admin', 'platform_admin') THEN
    RAISE EXCEPTION 'FORBIDDEN: Only shop_admin or platform_admin accounts may create a repair shop'
      USING ERRCODE = '42501';
  END IF;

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
    v_role,
    'business.created',
    'business',
    v_business_id::text,
    p_request_id,
    jsonb_build_object('name', trim(p_name))
  );

  RETURN v_business_id;
END;
$$;

CREATE OR REPLACE FUNCTION public.redeem_access_code_tx(
  p_actor_id uuid,
  p_fixspin_id text,
  p_code_hash text,
  p_grantee_type text,
  p_grantee_id uuid,
  p_grant_hours integer,
  p_request_id text
)
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_actor_role text;
  v_device_id uuid;
  v_code_row public.access_codes%ROWTYPE;
  v_grant_id uuid;
  v_now timestamptz := timezone('utc', now());
BEGIN
  SELECT role INTO v_actor_role FROM public.profiles WHERE id = p_actor_id;
  IF v_actor_role IS NULL OR v_actor_role NOT IN ('technician', 'shop_admin', 'platform_admin') THEN
    RAISE EXCEPTION 'NOT_FOUND_OR_DENIED' USING ERRCODE = 'P0002';
  END IF;

  IF p_grantee_type = 'user' AND p_grantee_id <> p_actor_id THEN
    RAISE EXCEPTION 'NOT_FOUND_OR_DENIED' USING ERRCODE = 'P0002';
  END IF;

  IF p_grantee_type = 'business' AND NOT public.is_active_business_member(p_grantee_id, p_actor_id) THEN
    RAISE EXCEPTION 'NOT_FOUND_OR_DENIED' USING ERRCODE = 'P0002';
  END IF;

  SELECT id INTO v_device_id
  FROM public.devices
  WHERE fixspin_id = p_fixspin_id;

  IF v_device_id IS NULL THEN
    RAISE EXCEPTION 'NOT_FOUND_OR_DENIED' USING ERRCODE = 'P0002';
  END IF;

  SELECT * INTO v_code_row
  FROM public.access_codes
  WHERE device_id = v_device_id
    AND code_hash = p_code_hash
    AND revoked_at IS NULL
    AND used_at IS NULL
    AND expires_at > v_now
  ORDER BY created_at DESC
  LIMIT 1
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'NOT_FOUND_OR_DENIED' USING ERRCODE = 'P0002';
  END IF;

  -- Ensure issuer is still the current owner
  IF NOT public.is_current_device_owner(v_device_id, v_code_row.issued_by) THEN
    RAISE EXCEPTION 'NOT_FOUND_OR_DENIED' USING ERRCODE = 'P0002';
  END IF;

  UPDATE public.access_codes
  SET used_at = v_now,
      used_by = p_actor_id
  WHERE id = v_code_row.id;

  INSERT INTO public.access_grants (
    device_id, granted_by, grantee_type, grantee_id, scope, expires_at
  ) VALUES (
    v_device_id,
    v_code_row.issued_by,
    p_grantee_type,
    p_grantee_id,
    v_code_row.intended_scope,
    v_now + make_interval(hours => greatest(1, least(p_grant_hours, 168)))
  )
  RETURNING id INTO v_grant_id;

  PERFORM public.write_audit_log(
    p_actor_id,
    v_actor_role,
    'grant.issued_via_code',
    'access_grant',
    v_grant_id::text,
    p_request_id,
    jsonb_build_object(
      'device_id', v_device_id,
      'grantee_type', p_grantee_type,
      'grantee_id', p_grantee_id,
      'scope', v_code_row.intended_scope
    )
  );

  RETURN v_grant_id;
END;
$$;
