-- ============================================================================
-- FixSpin Combined Schema (All Migrations 202612060001 - 202612100002)
-- Paste into Supabase Dashboard -> SQL Editor for zero-Docker setup.
-- ============================================================================

-- >>> 202612060001_slice1_foundation.sql
-- ============================================================================
-- FixSpin â€” Slice 1 Migration: Foundation, Profiles, Devices, Ownerships,
-- Identifiers, Evidence, Attachments, Audit Logs & Idempotency
-- ============================================================================

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_available_extensions WHERE name = 'pgcrypto') THEN
    CREATE EXTENSION IF NOT EXISTS pgcrypto;
  END IF;
END;
$$;

-- ----------------------------------------------------------------------------
-- Helper: shared append-only trigger for immutable tables (Â§5.3)
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.block_append_only_mutation()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  RAISE EXCEPTION 'IMMUTABLE_RECORD: % rows cannot be modified or deleted', TG_TABLE_NAME
    USING ERRCODE = '42501';
END;
$$;

CREATE OR REPLACE FUNCTION public.touch_updated_at()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  NEW.updated_at := timezone('utc', now());
  RETURN NEW;
END;
$$;

-- ----------------------------------------------------------------------------
-- 1. profiles
-- ----------------------------------------------------------------------------
CREATE TABLE public.profiles (
  id uuid PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
  role text NOT NULL DEFAULT 'customer'
    CHECK (role IN ('customer', 'technician', 'shop_admin', 'platform_admin')),
  display_name text NOT NULL DEFAULT 'FixSpin User',
  phone_masked text,
  preferred_locale text NOT NULL DEFAULT 'en-IN',
  preferred_timezone text NOT NULL DEFAULT 'Asia/Kolkata',
  is_anonymized boolean NOT NULL DEFAULT false,
  deleted_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT timezone('utc', now()),
  updated_at timestamptz NOT NULL DEFAULT timezone('utc', now())
);

CREATE INDEX idx_profiles_role ON public.profiles(role);

ALTER TABLE public.profiles ENABLE ROW LEVEL SECURITY;

CREATE TRIGGER trg_profiles_updated_at
  BEFORE UPDATE ON public.profiles
  FOR EACH ROW EXECUTE FUNCTION public.touch_updated_at();

CREATE OR REPLACE FUNCTION public.is_platform_admin(p_uid uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT EXISTS (
    SELECT 1
    FROM public.profiles
    WHERE id = p_uid AND role = 'platform_admin'
  );
$$;

-- Prevent self-escalation of profiles.role (Â§3)
-- Must be SECURITY INVOKER so current_user reflects the calling role, not the definer.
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
       OR public.is_platform_admin(auth.uid()) THEN
      RETURN NEW;
    END IF;
    RAISE EXCEPTION 'FORBIDDEN: Only platform administrators may change user roles'
      USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER trg_guard_profile_role_change
  BEFORE UPDATE ON public.profiles
  FOR EACH ROW EXECUTE FUNCTION public.guard_profile_role_change();

CREATE POLICY profiles_select_own
  ON public.profiles FOR SELECT
  TO authenticated
  USING (id = auth.uid() OR public.is_platform_admin(auth.uid()));

CREATE POLICY profiles_update_own
  ON public.profiles FOR UPDATE
  TO authenticated
  USING (id = auth.uid() OR public.is_platform_admin(auth.uid()))
  WITH CHECK (id = auth.uid() OR public.is_platform_admin(auth.uid()));

-- Auto-create customer profile on signup
CREATE OR REPLACE FUNCTION public.handle_new_auth_user()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  INSERT INTO public.profiles (id, role, display_name)
  VALUES (
    NEW.id,
    'customer',
    coalesce(nullif(trim(NEW.raw_user_meta_data ->> 'display_name'), ''), 'FixSpin Member')
  )
  ON CONFLICT (id) DO NOTHING;
  RETURN NEW;
END;
$$;

DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM information_schema.tables
    WHERE table_schema = 'auth' AND table_name = 'users'
  ) THEN
    DROP TRIGGER IF EXISTS on_auth_user_created ON auth.users;
    CREATE TRIGGER on_auth_user_created
      AFTER INSERT ON auth.users
      FOR EACH ROW EXECUTE FUNCTION public.handle_new_auth_user();
  END IF;
END;
$$;

-- ----------------------------------------------------------------------------
-- 2. devices
-- ----------------------------------------------------------------------------
CREATE TABLE public.devices (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  fixspin_id text NOT NULL UNIQUE
    CHECK (fixspin_id ~ '^FS-[A-Z]{2}-[0-9A-HJKMNP-TV-Z]{4}-[0-9A-HJKMNP-TV-Z]{4}-[0-9A-HJKMNP-TV-Z]$'),
  region_code text NOT NULL DEFAULT 'IN' CHECK (region_code ~ '^[A-Z]{2}$'),
  category text NOT NULL
    CHECK (category IN ('smartphone', 'laptop', 'tablet', 'smartwatch', 'television', 'appliance', 'other')),
  brand text NOT NULL CHECK (char_length(trim(brand)) >= 1),
  model text NOT NULL CHECK (char_length(trim(model)) >= 1),
  model_number text,
  specs jsonb NOT NULL DEFAULT '{}'::jsonb,
  status text NOT NULL DEFAULT 'active'
    CHECK (status IN ('active', 'transferred', 'disputed', 'archived')),
  verification_state text NOT NULL DEFAULT 'owner_declared'
    CHECK (verification_state IN (
      'owner_declared',
      'evidence_supported',
      'identifier_matched',
      'technician_inspected',
      'under_review',
      'rejected'
    )),
  created_by uuid NOT NULL REFERENCES public.profiles(id),
  created_at timestamptz NOT NULL DEFAULT timezone('utc', now()),
  updated_at timestamptz NOT NULL DEFAULT timezone('utc', now())
);

CREATE INDEX idx_devices_created_by ON public.devices(created_by);
CREATE INDEX idx_devices_status ON public.devices(status);
CREATE INDEX idx_devices_created_at_id ON public.devices(created_at DESC, id DESC);

ALTER TABLE public.devices ENABLE ROW LEVEL SECURITY;

CREATE TRIGGER trg_devices_updated_at
  BEFORE UPDATE ON public.devices
  FOR EACH ROW EXECUTE FUNCTION public.touch_updated_at();

-- ----------------------------------------------------------------------------
-- 3. device_ownerships (one current owner per device via partial unique index)
-- ----------------------------------------------------------------------------
CREATE TABLE public.device_ownerships (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  device_id uuid NOT NULL REFERENCES public.devices(id) ON DELETE CASCADE,
  owner_id uuid NOT NULL REFERENCES public.profiles(id),
  acquisition_type text NOT NULL DEFAULT 'manual_registration'
    CHECK (acquisition_type IN ('manual_registration', 'transfer', 'admin_recovery')),
  started_at timestamptz NOT NULL DEFAULT timezone('utc', now()),
  ended_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT timezone('utc', now())
);

CREATE UNIQUE INDEX uidx_device_ownerships_active
  ON public.device_ownerships(device_id)
  WHERE ended_at IS NULL;

CREATE INDEX idx_device_ownerships_owner_active
  ON public.device_ownerships(owner_id, ended_at);

CREATE INDEX idx_device_ownerships_device
  ON public.device_ownerships(device_id);

ALTER TABLE public.device_ownerships ENABLE ROW LEVEL SECURITY;

CREATE OR REPLACE FUNCTION public.is_current_device_owner(p_device_id uuid, p_uid uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT EXISTS (
    SELECT 1
    FROM public.device_ownerships
    WHERE device_id = p_device_id
      AND owner_id = p_uid
      AND ended_at IS NULL
  );
$$;

-- Devices RLS (Slice 1: current owner + platform_admin; Slice 2 adds grant access)
CREATE POLICY devices_select_owner
  ON public.devices FOR SELECT
  TO authenticated
  USING (
    public.is_current_device_owner(id, auth.uid())
    OR public.is_platform_admin(auth.uid())
  );

CREATE POLICY devices_update_owner
  ON public.devices FOR UPDATE
  TO authenticated
  USING (public.is_current_device_owner(id, auth.uid()))
  WITH CHECK (public.is_current_device_owner(id, auth.uid()));

-- Ownerships RLS: users see only their own ownership rows (hides previous owners' PII)
CREATE POLICY device_ownerships_select_self
  ON public.device_ownerships FOR SELECT
  TO authenticated
  USING (
    owner_id = auth.uid()
    OR public.is_platform_admin(auth.uid())
  );

-- ----------------------------------------------------------------------------
-- 4. device_identifiers (AES-256-GCM encrypted at rest + HMAC-SHA256)
-- ----------------------------------------------------------------------------
CREATE TABLE public.device_identifiers (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  device_id uuid NOT NULL REFERENCES public.devices(id) ON DELETE CASCADE,
  identifier_type text NOT NULL
    CHECK (identifier_type IN ('serial', 'imei', 'imei2', 'mac', 'other')),
  ciphertext text NOT NULL,
  iv text NOT NULL,
  auth_tag text NOT NULL,
  key_version text NOT NULL,
  hmac_sha256 text NOT NULL,
  last4 text NOT NULL CHECK (char_length(last4) <= 4),
  created_at timestamptz NOT NULL DEFAULT timezone('utc', now())
);

CREATE INDEX idx_device_identifiers_device ON public.device_identifiers(device_id);
CREATE INDEX idx_device_identifiers_hmac ON public.device_identifiers(identifier_type, hmac_sha256);

ALTER TABLE public.device_identifiers ENABLE ROW LEVEL SECURITY;

-- Column-level restriction: ciphertext/iv/auth_tag/hmac_sha256 are never readable directly by clients
REVOKE ALL ON public.device_identifiers FROM anon, authenticated;
GRANT SELECT (id, device_id, identifier_type, key_version, last4, created_at)
  ON public.device_identifiers TO authenticated;

CREATE POLICY device_identifiers_select_owner
  ON public.device_identifiers FOR SELECT
  TO authenticated
  USING (
    public.is_current_device_owner(device_id, auth.uid())
    OR public.is_platform_admin(auth.uid())
  );

-- ----------------------------------------------------------------------------
-- 5. verification_evidence
-- ----------------------------------------------------------------------------
CREATE TABLE public.verification_evidence (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  device_id uuid NOT NULL REFERENCES public.devices(id) ON DELETE CASCADE,
  submitted_by uuid NOT NULL REFERENCES public.profiles(id),
  evidence_type text NOT NULL
    CHECK (evidence_type IN ('invoice', 'device_photo', 'box_label', 'diagnostic_note', 'other')),
  storage_path text,
  notes text,
  verification_state text NOT NULL DEFAULT 'owner_declared'
    CHECK (verification_state IN (
      'owner_declared',
      'evidence_supported',
      'identifier_matched',
      'technician_inspected',
      'under_review',
      'rejected'
    )),
  reviewed_by uuid REFERENCES public.profiles(id),
  reviewed_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT timezone('utc', now())
);

CREATE INDEX idx_verification_evidence_device ON public.verification_evidence(device_id);
CREATE INDEX idx_verification_evidence_submitted ON public.verification_evidence(submitted_by);

ALTER TABLE public.verification_evidence ENABLE ROW LEVEL SECURITY;

CREATE POLICY verification_evidence_select_owner
  ON public.verification_evidence FOR SELECT
  TO authenticated
  USING (
    public.is_current_device_owner(device_id, auth.uid())
    OR public.is_platform_admin(auth.uid())
  );

CREATE POLICY verification_evidence_insert_owner
  ON public.verification_evidence FOR INSERT
  TO authenticated
  WITH CHECK (
    submitted_by = auth.uid()
    AND public.is_current_device_owner(device_id, auth.uid())
  );

-- ----------------------------------------------------------------------------
-- 6. attachments (metadata for private storage bucket)
-- ----------------------------------------------------------------------------
CREATE TABLE public.attachments (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  owner_id uuid NOT NULL REFERENCES public.profiles(id),
  device_id uuid REFERENCES public.devices(id) ON DELETE CASCADE,
  repair_job_id uuid,
  bucket_id text NOT NULL DEFAULT 'fixspin-private',
  object_path text NOT NULL UNIQUE,
  mime_type text NOT NULL
    CHECK (mime_type IN ('image/jpeg', 'image/png', 'image/webp', 'application/pdf')),
  size_bytes integer NOT NULL CHECK (size_bytes > 0 AND size_bytes <= 10485760),
  exif_stripped boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT timezone('utc', now())
);

CREATE INDEX idx_attachments_device ON public.attachments(device_id);
CREATE INDEX idx_attachments_owner ON public.attachments(owner_id);

ALTER TABLE public.attachments ENABLE ROW LEVEL SECURITY;

CREATE POLICY attachments_select_owner
  ON public.attachments FOR SELECT
  TO authenticated
  USING (
    owner_id = auth.uid()
    OR (device_id IS NOT NULL AND public.is_current_device_owner(device_id, auth.uid()))
    OR public.is_platform_admin(auth.uid())
  );

CREATE POLICY attachments_insert_owner
  ON public.attachments FOR INSERT
  TO authenticated
  WITH CHECK (
    owner_id = auth.uid()
    AND (device_id IS NULL OR public.is_current_device_owner(device_id, auth.uid()))
  );

-- ----------------------------------------------------------------------------
-- 7. audit_logs (append-only)
-- ----------------------------------------------------------------------------
CREATE TABLE public.audit_logs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  actor_id uuid REFERENCES public.profiles(id),
  actor_role text,
  action text NOT NULL,
  target_type text NOT NULL,
  target_id text NOT NULL,
  request_id text NOT NULL,
  metadata jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT timezone('utc', now())
);

CREATE INDEX idx_audit_logs_target ON public.audit_logs(target_type, target_id);
CREATE INDEX idx_audit_logs_actor ON public.audit_logs(actor_id, created_at DESC);

ALTER TABLE public.audit_logs ENABLE ROW LEVEL SECURITY;

CREATE TRIGGER trg_audit_logs_append_only
  BEFORE UPDATE OR DELETE ON public.audit_logs
  FOR EACH ROW EXECUTE FUNCTION public.block_append_only_mutation();

CREATE POLICY audit_logs_select_admin_or_self
  ON public.audit_logs FOR SELECT
  TO authenticated
  USING (
    public.is_platform_admin(auth.uid())
    OR actor_id = auth.uid()
  );

CREATE OR REPLACE FUNCTION public.write_audit_log(
  p_actor_id uuid,
  p_actor_role text,
  p_action text,
  p_target_type text,
  p_target_id text,
  p_request_id text,
  p_metadata jsonb DEFAULT '{}'::jsonb
)
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_id uuid;
BEGIN
  INSERT INTO public.audit_logs (
    actor_id, actor_role, action, target_type, target_id, request_id, metadata
  ) VALUES (
    p_actor_id, p_actor_role, p_action, p_target_type, p_target_id, p_request_id, coalesce(p_metadata, '{}'::jsonb)
  )
  RETURNING id INTO v_id;
  RETURN v_id;
END;
$$;

-- ----------------------------------------------------------------------------
-- 8. idempotency_keys (Â§5.4)
-- ----------------------------------------------------------------------------
CREATE TABLE public.idempotency_keys (
  key text NOT NULL,
  actor_id uuid NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  endpoint text NOT NULL,
  request_hash text NOT NULL,
  status_code integer NOT NULL,
  response_body jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT timezone('utc', now()),
  PRIMARY KEY (actor_id, endpoint, key)
);

ALTER TABLE public.idempotency_keys ENABLE ROW LEVEL SECURITY;

CREATE POLICY idempotency_keys_select_own
  ON public.idempotency_keys FOR SELECT
  TO authenticated
  USING (actor_id = auth.uid());

-- ----------------------------------------------------------------------------
-- 9. Transactional Device Registration (Â§5.4)
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.register_device_tx(
  p_actor_id uuid,
  p_fixspin_id text,
  p_region_code text,
  p_category text,
  p_brand text,
  p_model text,
  p_model_number text,
  p_specs jsonb,
  p_identifiers jsonb,
  p_request_id text
)
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_role text;
  v_device_id uuid;
  v_item jsonb;
BEGIN
  SELECT role INTO v_role FROM public.profiles WHERE id = p_actor_id;
  IF v_role IS NULL OR v_role <> 'customer' THEN
    RAISE EXCEPTION 'FORBIDDEN: Only customers may register devices'
      USING ERRCODE = '42501';
  END IF;

  INSERT INTO public.devices (
    fixspin_id, region_code, category, brand, model, model_number, specs, created_by
  ) VALUES (
    p_fixspin_id,
    p_region_code,
    p_category,
    trim(p_brand),
    trim(p_model),
    nullif(trim(coalesce(p_model_number, '')), ''),
    coalesce(p_specs, '{}'::jsonb),
    p_actor_id
  )
  RETURNING id INTO v_device_id;

  INSERT INTO public.device_ownerships (
    device_id, owner_id, acquisition_type
  ) VALUES (
    v_device_id, p_actor_id, 'manual_registration'
  );

  IF p_identifiers IS NOT NULL AND jsonb_typeof(p_identifiers) = 'array' THEN
    FOR v_item IN SELECT * FROM jsonb_array_elements(p_identifiers)
    LOOP
      INSERT INTO public.device_identifiers (
        device_id, identifier_type, ciphertext, iv, auth_tag, key_version, hmac_sha256, last4
      ) VALUES (
        v_device_id,
        v_item ->> 'identifierType',
        v_item ->> 'ciphertext',
        v_item ->> 'iv',
        v_item ->> 'authTag',
        v_item ->> 'keyVersion',
        v_item ->> 'hmacSha256',
        v_item ->> 'last4'
      );
    END LOOP;
  END IF;

  PERFORM public.write_audit_log(
    p_actor_id,
    v_role,
    'device.registered',
    'device',
    v_device_id::text,
    p_request_id,
    jsonb_build_object('fixspin_id', p_fixspin_id, 'category', p_category)
  );

  RETURN v_device_id;
END;
$$;

-- ----------------------------------------------------------------------------
-- 10. Private Storage Bucket & Policies (Â§4)
-- ----------------------------------------------------------------------------
DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM information_schema.tables
    WHERE table_schema = 'storage' AND table_name = 'buckets'
  ) THEN
    INSERT INTO storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
    VALUES (
      'fixspin-private',
      'fixspin-private',
      false,
      10485760,
      ARRAY['image/jpeg', 'image/png', 'image/webp', 'application/pdf']
    )
    ON CONFLICT (id) DO UPDATE SET
      public = false,
      file_size_limit = 10485760,
      allowed_mime_types = ARRAY['image/jpeg', 'image/png', 'image/webp', 'application/pdf'];
  END IF;

  IF EXISTS (
    SELECT 1 FROM information_schema.tables
    WHERE table_schema = 'storage' AND table_name = 'objects'
  ) THEN
    DROP POLICY IF EXISTS fixspin_private_select ON storage.objects;
    CREATE POLICY fixspin_private_select
      ON storage.objects FOR SELECT
      TO authenticated
      USING (
        bucket_id = 'fixspin-private'
        AND EXISTS (
          SELECT 1 FROM public.attachments a
          WHERE a.object_path = name
            AND (
              a.owner_id = auth.uid()
              OR (a.device_id IS NOT NULL AND public.is_current_device_owner(a.device_id, auth.uid()))
              OR public.is_platform_admin(auth.uid())
            )
        )
      );

    DROP POLICY IF EXISTS fixspin_private_insert ON storage.objects;
    CREATE POLICY fixspin_private_insert
      ON storage.objects FOR INSERT
      TO authenticated
      WITH CHECK (
        bucket_id = 'fixspin-private'
        AND (storage.foldername(name))[1] = auth.uid()::text
      );
  END IF;
END;
$$;


-- >>> 202612060002_slice2_access.sql
-- ============================================================================
-- FixSpin â€” Slice 2 Migration: Businesses, Members, Access Codes,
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

-- Crucial Â§3 enforcement:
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


-- >>> 202612060003_slice3_repairs.sql
-- ============================================================================
-- FixSpin â€” Slice 3 Migration: Repair Jobs, Estimates, Approvals, Parts,
-- Finalized Repair Records (Append-Only), Amendments, Disputes & Notifications
-- ============================================================================

-- ----------------------------------------------------------------------------
-- 1. repair_jobs
-- ----------------------------------------------------------------------------
CREATE TABLE public.repair_jobs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  device_id uuid NOT NULL REFERENCES public.devices(id) ON DELETE CASCADE,
  customer_id uuid NOT NULL REFERENCES public.profiles(id),
  technician_id uuid REFERENCES public.profiles(id),
  business_id uuid REFERENCES public.businesses(id),
  grant_id uuid NOT NULL REFERENCES public.access_grants(id),
  status text NOT NULL DEFAULT 'created'
    CHECK (status IN (
      'created',
      'diagnosed',
      'estimate_sent',
      'approved',
      'rejected',
      'in_progress',
      'completed',
      'customer_confirmed',
      'disputed',
      'correction_requested',
      'cancelled'
    )),
  intake_notes text NOT NULL CHECK (char_length(trim(intake_notes)) >= 5),
  diagnosis_notes text,
  completion_notes text,
  currency text NOT NULL DEFAULT 'INR' CHECK (currency ~ '^[A-Z]{3}$'),
  finalized_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT timezone('utc', now()),
  updated_at timestamptz NOT NULL DEFAULT timezone('utc', now())
);

CREATE INDEX idx_repair_jobs_device ON public.repair_jobs(device_id, created_at DESC);
CREATE INDEX idx_repair_jobs_tech ON public.repair_jobs(technician_id, status);
CREATE INDEX idx_repair_jobs_customer ON public.repair_jobs(customer_id, status);
CREATE INDEX idx_repair_jobs_business ON public.repair_jobs(business_id, status);

ALTER TABLE public.repair_jobs ENABLE ROW LEVEL SECURITY;

CREATE TRIGGER trg_repair_jobs_updated_at
  BEFORE UPDATE ON public.repair_jobs
  FOR EACH ROW EXECUTE FUNCTION public.touch_updated_at();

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
        OR rj.customer_id = p_uid
        OR rj.technician_id = p_uid
        OR (rj.business_id IS NOT NULL AND public.is_active_business_member(rj.business_id, p_uid))
        OR public.has_active_device_grant(rj.device_id, p_uid, 'view_repairs')
        OR public.is_platform_admin(p_uid)
      )
  );
$$;

CREATE POLICY repair_jobs_select_authorized
  ON public.repair_jobs FOR SELECT
  TO authenticated
  USING (public.can_view_repair_job(id, auth.uid()));

-- State machine enforcement trigger on repair_jobs (Â§5.2)
CREATE OR REPLACE FUNCTION public.guard_repair_job_transition()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public
AS $$
DECLARE
  v_allowed boolean := false;
BEGIN
  IF NEW.status = OLD.status THEN
    -- Prevent editing notes after finalization
    IF OLD.status IN ('completed', 'customer_confirmed', 'disputed', 'correction_requested', 'cancelled')
       AND (
         NEW.intake_notes IS DISTINCT FROM OLD.intake_notes
         OR NEW.diagnosis_notes IS DISTINCT FROM OLD.diagnosis_notes
         OR NEW.completion_notes IS DISTINCT FROM OLD.completion_notes
       ) THEN
      RAISE EXCEPTION 'IMMUTABLE_RECORD: Finalized repair job notes cannot be altered'
        USING ERRCODE = '42501';
    END IF;
    RETURN NEW;
  END IF;

  v_allowed := CASE OLD.status
    WHEN 'created' THEN NEW.status IN ('diagnosed', 'cancelled', 'disputed')
    WHEN 'diagnosed' THEN NEW.status IN ('estimate_sent', 'cancelled', 'disputed')
    WHEN 'estimate_sent' THEN NEW.status IN ('approved', 'rejected', 'cancelled', 'disputed')
    WHEN 'approved' THEN NEW.status IN ('in_progress', 'cancelled', 'disputed')
    WHEN 'rejected' THEN NEW.status IN ('estimate_sent', 'cancelled', 'disputed')
    WHEN 'in_progress' THEN NEW.status IN ('completed', 'cancelled', 'disputed')
    WHEN 'completed' THEN NEW.status IN ('customer_confirmed', 'disputed', 'correction_requested')
    WHEN 'customer_confirmed' THEN NEW.status IN ('disputed', 'correction_requested')
    WHEN 'disputed' THEN NEW.status IN ('correction_requested')
    ELSE false
  END;

  IF NOT v_allowed THEN
    RAISE EXCEPTION 'ILLEGAL_TRANSITION: Cannot transition repair job from % to %', OLD.status, NEW.status
      USING ERRCODE = '22023';
  END IF;

  RETURN NEW;
END;
$$;

CREATE TRIGGER trg_guard_repair_job_transition
  BEFORE UPDATE ON public.repair_jobs
  FOR EACH ROW EXECUTE FUNCTION public.guard_repair_job_transition();

-- Block DELETE on repair_jobs
CREATE TRIGGER trg_repair_jobs_no_delete
  BEFORE DELETE ON public.repair_jobs
  FOR EACH ROW EXECUTE FUNCTION public.block_append_only_mutation();

-- ----------------------------------------------------------------------------
-- 2. repair_estimates (immutable once sent)
-- ----------------------------------------------------------------------------
CREATE TABLE public.repair_estimates (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  repair_job_id uuid NOT NULL REFERENCES public.repair_jobs(id) ON DELETE CASCADE,
  version integer NOT NULL CHECK (version >= 1),
  created_by uuid NOT NULL REFERENCES public.profiles(id),
  labor_amount_paise integer NOT NULL CHECK (labor_amount_paise >= 0),
  parts_amount_paise integer NOT NULL CHECK (parts_amount_paise >= 0),
  total_amount_paise integer NOT NULL
    CHECK (total_amount_paise = labor_amount_paise + parts_amount_paise),
  currency text NOT NULL DEFAULT 'INR' CHECK (currency ~ '^[A-Z]{3}$'),
  line_items jsonb NOT NULL DEFAULT '[]'::jsonb,
  notes text,
  status text NOT NULL DEFAULT 'draft'
    CHECK (status IN ('draft', 'sent', 'approved', 'rejected', 'superseded')),
  sent_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT timezone('utc', now()),
  UNIQUE (repair_job_id, version)
);

CREATE INDEX idx_repair_estimates_job ON public.repair_estimates(repair_job_id, version DESC);
ALTER TABLE public.repair_estimates ENABLE ROW LEVEL SECURITY;

CREATE POLICY repair_estimates_select_authorized
  ON public.repair_estimates FOR SELECT
  TO authenticated
  USING (public.can_view_repair_job(repair_job_id, auth.uid()));

-- Estimates are immutable once estimate_sent (only status transitions sent -> approved/rejected/superseded allowed)
CREATE OR REPLACE FUNCTION public.guard_repair_estimate_mutation()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'IMMUTABLE_RECORD: repair_estimates cannot be deleted' USING ERRCODE = '42501';
  END IF;

  IF OLD.status <> 'draft' THEN
    IF NEW.labor_amount_paise IS DISTINCT FROM OLD.labor_amount_paise
       OR NEW.parts_amount_paise IS DISTINCT FROM OLD.parts_amount_paise
       OR NEW.total_amount_paise IS DISTINCT FROM OLD.total_amount_paise
       OR NEW.line_items IS DISTINCT FROM OLD.line_items
       OR NEW.notes IS DISTINCT FROM OLD.notes THEN
      RAISE EXCEPTION 'IMMUTABLE_RECORD: Sent estimates cannot be modified; create a new version instead'
        USING ERRCODE = '42501';
    END IF;
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER trg_guard_repair_estimate
  BEFORE UPDATE OR DELETE ON public.repair_estimates
  FOR EACH ROW EXECUTE FUNCTION public.guard_repair_estimate_mutation();

-- ----------------------------------------------------------------------------
-- 3. repair_approvals (append-only)
-- ----------------------------------------------------------------------------
CREATE TABLE public.repair_approvals (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  repair_job_id uuid NOT NULL REFERENCES public.repair_jobs(id) ON DELETE CASCADE,
  estimate_id uuid NOT NULL REFERENCES public.repair_estimates(id),
  customer_id uuid NOT NULL REFERENCES public.profiles(id),
  decision text NOT NULL CHECK (decision IN ('approved', 'rejected')),
  reason text,
  decided_at timestamptz NOT NULL DEFAULT timezone('utc', now())
);

CREATE INDEX idx_repair_approvals_job ON public.repair_approvals(repair_job_id, decided_at DESC);
ALTER TABLE public.repair_approvals ENABLE ROW LEVEL SECURITY;

CREATE TRIGGER trg_repair_approvals_append_only
  BEFORE UPDATE OR DELETE ON public.repair_approvals
  FOR EACH ROW EXECUTE FUNCTION public.block_append_only_mutation();

CREATE POLICY repair_approvals_select_authorized
  ON public.repair_approvals FOR SELECT
  TO authenticated
  USING (public.can_view_repair_job(repair_job_id, auth.uid()));

-- ----------------------------------------------------------------------------
-- 4. repair_records (append-only finalized repair snapshot)
-- ----------------------------------------------------------------------------
CREATE TABLE public.repair_records (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  repair_job_id uuid NOT NULL UNIQUE REFERENCES public.repair_jobs(id) ON DELETE CASCADE,
  device_id uuid NOT NULL REFERENCES public.devices(id),
  author_id uuid NOT NULL REFERENCES public.profiles(id),
  business_id uuid REFERENCES public.businesses(id),
  summary text NOT NULL,
  diagnosis text NOT NULL,
  work_performed text NOT NULL,
  total_amount_paise integer NOT NULL DEFAULT 0 CHECK (total_amount_paise >= 0),
  currency text NOT NULL DEFAULT 'INR' CHECK (currency ~ '^[A-Z]{3}$'),
  finalized_at timestamptz NOT NULL DEFAULT timezone('utc', now()),
  created_at timestamptz NOT NULL DEFAULT timezone('utc', now())
);

CREATE INDEX idx_repair_records_device ON public.repair_records(device_id, finalized_at DESC);
ALTER TABLE public.repair_records ENABLE ROW LEVEL SECURITY;

CREATE TRIGGER trg_repair_records_append_only
  BEFORE UPDATE OR DELETE ON public.repair_records
  FOR EACH ROW EXECUTE FUNCTION public.block_append_only_mutation();

CREATE POLICY repair_records_select_authorized
  ON public.repair_records FOR SELECT
  TO authenticated
  USING (public.can_view_repair_job(repair_job_id, auth.uid()));

-- ----------------------------------------------------------------------------
-- 5. repair_parts
-- ----------------------------------------------------------------------------
CREATE TABLE public.repair_parts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  repair_job_id uuid NOT NULL REFERENCES public.repair_jobs(id) ON DELETE CASCADE,
  part_name text NOT NULL,
  part_grade text NOT NULL CHECK (part_grade IN ('oem', 'aftermarket', 'refurbished', 'pulled', 'unknown')),
  quantity integer NOT NULL DEFAULT 1 CHECK (quantity > 0),
  unit_price_paise integer NOT NULL DEFAULT 0 CHECK (unit_price_paise >= 0),
  warranty_months integer NOT NULL DEFAULT 0 CHECK (warranty_months >= 0),
  created_at timestamptz NOT NULL DEFAULT timezone('utc', now())
);

CREATE INDEX idx_repair_parts_job ON public.repair_parts(repair_job_id);
ALTER TABLE public.repair_parts ENABLE ROW LEVEL SECURITY;

CREATE TRIGGER trg_repair_parts_append_only_after_final
  BEFORE UPDATE OR DELETE ON public.repair_parts
  FOR EACH ROW EXECUTE FUNCTION public.block_append_only_mutation();

CREATE POLICY repair_parts_select_authorized
  ON public.repair_parts FOR SELECT
  TO authenticated
  USING (public.can_view_repair_job(repair_job_id, auth.uid()));

-- ----------------------------------------------------------------------------
-- 6. repair_warranties (append-only)
-- ----------------------------------------------------------------------------
CREATE TABLE public.repair_warranties (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  repair_record_id uuid NOT NULL REFERENCES public.repair_records(id) ON DELETE CASCADE,
  coverage_summary text NOT NULL,
  duration_days integer NOT NULL CHECK (duration_days >= 0),
  starts_at timestamptz NOT NULL,
  ends_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT timezone('utc', now())
);

CREATE INDEX idx_repair_warranties_record ON public.repair_warranties(repair_record_id);
ALTER TABLE public.repair_warranties ENABLE ROW LEVEL SECURITY;

CREATE TRIGGER trg_repair_warranties_append_only
  BEFORE UPDATE OR DELETE ON public.repair_warranties
  FOR EACH ROW EXECUTE FUNCTION public.block_append_only_mutation();

CREATE POLICY repair_warranties_select_authorized
  ON public.repair_warranties FOR SELECT
  TO authenticated
  USING (
    EXISTS (
      SELECT 1 FROM public.repair_records rr
      WHERE rr.id = repair_warranties.repair_record_id
        AND public.can_view_repair_job(rr.repair_job_id, auth.uid())
    )
  );

-- ----------------------------------------------------------------------------
-- 7. repair_amendments (append-only linked corrections Â§5.3)
-- ----------------------------------------------------------------------------
CREATE TABLE public.repair_amendments (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  amends_record_id uuid NOT NULL REFERENCES public.repair_records(id) ON DELETE RESTRICT,
  repair_job_id uuid NOT NULL REFERENCES public.repair_jobs(id),
  author_id uuid NOT NULL REFERENCES public.profiles(id),
  author_role text NOT NULL,
  reason text NOT NULL CHECK (char_length(trim(reason)) >= 5),
  field_diff jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT timezone('utc', now())
);

CREATE INDEX idx_repair_amendments_record ON public.repair_amendments(amends_record_id, created_at ASC);
ALTER TABLE public.repair_amendments ENABLE ROW LEVEL SECURITY;

CREATE TRIGGER trg_repair_amendments_append_only
  BEFORE UPDATE OR DELETE ON public.repair_amendments
  FOR EACH ROW EXECUTE FUNCTION public.block_append_only_mutation();

CREATE POLICY repair_amendments_select_authorized
  ON public.repair_amendments FOR SELECT
  TO authenticated
  USING (public.can_view_repair_job(repair_job_id, auth.uid()));

-- ----------------------------------------------------------------------------
-- 8. disputes
-- ----------------------------------------------------------------------------
CREATE TABLE public.disputes (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  device_id uuid NOT NULL REFERENCES public.devices(id),
  repair_job_id uuid REFERENCES public.repair_jobs(id),
  opened_by uuid NOT NULL REFERENCES public.profiles(id),
  reason text NOT NULL CHECK (char_length(trim(reason)) >= 10),
  status text NOT NULL DEFAULT 'open'
    CHECK (status IN ('open', 'under_review', 'resolved', 'dismissed')),
  resolution_notes text,
  resolved_by uuid REFERENCES public.profiles(id),
  resolved_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT timezone('utc', now()),
  updated_at timestamptz NOT NULL DEFAULT timezone('utc', now())
);

CREATE INDEX idx_disputes_status ON public.disputes(status, created_at DESC);
CREATE INDEX idx_disputes_device ON public.disputes(device_id);
ALTER TABLE public.disputes ENABLE ROW LEVEL SECURITY;

CREATE TRIGGER trg_disputes_updated_at
  BEFORE UPDATE ON public.disputes
  FOR EACH ROW EXECUTE FUNCTION public.touch_updated_at();

CREATE POLICY disputes_select_parties_or_admin
  ON public.disputes FOR SELECT
  TO authenticated
  USING (
    opened_by = auth.uid()
    OR public.is_current_device_owner(device_id, auth.uid())
    OR (repair_job_id IS NOT NULL AND public.can_view_repair_job(repair_job_id, auth.uid()))
    OR public.is_platform_admin(auth.uid())
  );

CREATE POLICY disputes_insert_owner
  ON public.disputes FOR INSERT
  TO authenticated
  WITH CHECK (
    opened_by = auth.uid()
    AND (
      public.is_current_device_owner(device_id, auth.uid())
      OR public.is_platform_admin(auth.uid())
    )
  );

CREATE POLICY disputes_update_admin_only
  ON public.disputes FOR UPDATE
  TO authenticated
  USING (public.is_platform_admin(auth.uid()))
  WITH CHECK (public.is_platform_admin(auth.uid()));

-- ----------------------------------------------------------------------------
-- 9. notifications
-- ----------------------------------------------------------------------------
CREATE TABLE public.notifications (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  event_type text NOT NULL,
  title text NOT NULL,
  body text NOT NULL,
  target_url text,
  read_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT timezone('utc', now())
);

CREATE INDEX idx_notifications_user ON public.notifications(user_id, read_at, created_at DESC);
ALTER TABLE public.notifications ENABLE ROW LEVEL SECURITY;

CREATE POLICY notifications_select_own
  ON public.notifications FOR SELECT
  TO authenticated
  USING (user_id = auth.uid());

CREATE POLICY notifications_update_own
  ON public.notifications FOR UPDATE
  TO authenticated
  USING (user_id = auth.uid())
  WITH CHECK (user_id = auth.uid());

-- ----------------------------------------------------------------------------
-- 10. Transactional Repair Workflow RPCs (Â§5.2, Â§5.3, Â§5.4)
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.create_repair_job_tx(
  p_actor_id uuid,
  p_device_id uuid,
  p_grant_id uuid,
  p_intake_notes text,
  p_technician_id uuid,
  p_request_id text
)
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_actor_role text;
  v_grant public.access_grants%ROWTYPE;
  v_owner_id uuid;
  v_tech_id uuid;
  v_business_id uuid;
  v_job_id uuid;
  v_now timestamptz := timezone('utc', now());
BEGIN
  SELECT role INTO v_actor_role FROM public.profiles WHERE id = p_actor_id;

  SELECT * INTO v_grant
  FROM public.access_grants
  WHERE id = p_grant_id
    AND device_id = p_device_id
    AND revoked_at IS NULL
    AND expires_at > v_now
    AND 'create_repair' = ANY(scope);

  IF NOT FOUND THEN
    RAISE EXCEPTION 'FORBIDDEN: Active create_repair grant is required' USING ERRCODE = '42501';
  END IF;

  IF v_grant.grantee_type = 'user' THEN
    IF v_grant.grantee_id <> p_actor_id THEN
      RAISE EXCEPTION 'FORBIDDEN: Grant belongs to another technician' USING ERRCODE = '42501';
    END IF;
    v_tech_id := p_actor_id;
    v_business_id := NULL;
  ELSE
    -- Business grant: actor must be active member of that business
    IF NOT public.is_active_business_member(v_grant.grantee_id, p_actor_id) THEN
      RAISE EXCEPTION 'FORBIDDEN: Not an active member of the granted shop' USING ERRCODE = '42501';
    END IF;
    v_business_id := v_grant.grantee_id;
    IF p_technician_id IS NOT NULL THEN
      IF NOT public.is_active_business_member(v_grant.grantee_id, p_technician_id) THEN
        RAISE EXCEPTION 'FORBIDDEN: Assigned technician is not an active shop member' USING ERRCODE = '42501';
      END IF;
      v_tech_id := p_technician_id;
    ELSE
      v_tech_id := p_actor_id;
    END IF;
  END IF;

  SELECT owner_id INTO v_owner_id
  FROM public.device_ownerships
  WHERE device_id = p_device_id AND ended_at IS NULL;

  IF v_owner_id IS NULL THEN
    RAISE EXCEPTION 'NOT_FOUND: Device has no active owner' USING ERRCODE = 'P0002';
  END IF;

  INSERT INTO public.repair_jobs (
    device_id, customer_id, technician_id, business_id, grant_id, status, intake_notes
  ) VALUES (
    p_device_id, v_owner_id, v_tech_id, v_business_id, p_grant_id, 'created', trim(p_intake_notes)
  )
  RETURNING id INTO v_job_id;

  PERFORM public.write_audit_log(
    p_actor_id,
    v_actor_role,
    'repair_job.created',
    'repair_job',
    v_job_id::text,
    p_request_id,
    jsonb_build_object('device_id', p_device_id, 'grant_id', p_grant_id)
  );

  RETURN v_job_id;
END;
$$;

CREATE OR REPLACE FUNCTION public.transition_repair_job_tx(
  p_actor_id uuid,
  p_job_id uuid,
  p_action text,
  p_payload jsonb,
  p_request_id text
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_job public.repair_jobs%ROWTYPE;
  v_actor_role text;
  v_is_owner boolean;
  v_is_tech boolean;
  v_now timestamptz := timezone('utc', now());
  v_next_version integer;
  v_estimate_id uuid;
  v_estimate public.repair_estimates%ROWTYPE;
  v_record_id uuid;
  v_part jsonb;
  v_warranty_days integer;
  v_dispute_id uuid;
BEGIN
  SELECT role INTO v_actor_role FROM public.profiles WHERE id = p_actor_id;

  SELECT * INTO v_job FROM public.repair_jobs WHERE id = p_job_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'NOT_FOUND_OR_DENIED' USING ERRCODE = 'P0002';
  END IF;

  v_is_owner := public.is_current_device_owner(v_job.device_id, p_actor_id);
  v_is_tech := (v_job.technician_id = p_actor_id);

  IF p_action = 'diagnose' THEN
    IF NOT v_is_tech THEN
      RAISE EXCEPTION 'FORBIDDEN: Only assigned technician may submit diagnosis' USING ERRCODE = '42501';
    END IF;
    UPDATE public.repair_jobs
    SET status = 'diagnosed',
        diagnosis_notes = trim(p_payload ->> 'diagnosisNotes')
    WHERE id = p_job_id;

  ELSIF p_action = 'send_estimate' THEN
    IF NOT v_is_tech THEN
      RAISE EXCEPTION 'FORBIDDEN: Only assigned technician may send estimate' USING ERRCODE = '42501';
    END IF;
    IF v_job.status NOT IN ('diagnosed', 'rejected') THEN
      RAISE EXCEPTION 'ILLEGAL_TRANSITION: Cannot send estimate from status %', v_job.status USING ERRCODE = '22023';
    END IF;

    UPDATE public.repair_estimates
    SET status = 'superseded'
    WHERE repair_job_id = p_job_id AND status IN ('sent', 'rejected');

    SELECT coalesce(max(version), 0) + 1 INTO v_next_version
    FROM public.repair_estimates WHERE repair_job_id = p_job_id;

    INSERT INTO public.repair_estimates (
      repair_job_id, version, created_by, labor_amount_paise, parts_amount_paise,
      total_amount_paise, currency, line_items, notes, status, sent_at
    ) VALUES (
      p_job_id,
      v_next_version,
      p_actor_id,
      (p_payload ->> 'laborAmountPaise')::integer,
      (p_payload ->> 'partsAmountPaise')::integer,
      (p_payload ->> 'laborAmountPaise')::integer + (p_payload ->> 'partsAmountPaise')::integer,
      coalesce(nullif(p_payload ->> 'currency', ''), 'INR'),
      coalesce(p_payload -> 'lineItems', '[]'::jsonb),
      nullif(trim(coalesce(p_payload ->> 'notes', '')), ''),
      'sent',
      v_now
    )
    RETURNING id INTO v_estimate_id;

    UPDATE public.repair_jobs SET status = 'estimate_sent' WHERE id = p_job_id;

    INSERT INTO public.notifications (user_id, event_type, title, body, target_url)
    VALUES (
      v_job.customer_id,
      'estimate_sent',
      'Repair estimate ready for approval',
      'A new itemized repair estimate has been submitted for your review.',
      '/repairs/' || p_job_id::text
    );

  ELSIF p_action IN ('approve_estimate', 'reject_estimate') THEN
    IF NOT v_is_owner THEN
      RAISE EXCEPTION 'FORBIDDEN: Only device owner may approve or reject estimates' USING ERRCODE = '42501';
    END IF;
    IF v_job.status <> 'estimate_sent' THEN
      RAISE EXCEPTION 'ILLEGAL_TRANSITION: Job is not awaiting estimate approval' USING ERRCODE = '22023';
    END IF;

    SELECT * INTO v_estimate
    FROM public.repair_estimates
    WHERE id = (p_payload ->> 'estimateId')::uuid
      AND repair_job_id = p_job_id
      AND status = 'sent'
    FOR UPDATE;

    IF NOT FOUND THEN
      RAISE EXCEPTION 'NOT_FOUND_OR_DENIED: Active sent estimate not found' USING ERRCODE = 'P0002';
    END IF;

    INSERT INTO public.repair_approvals (
      repair_job_id, estimate_id, customer_id, decision, reason
    ) VALUES (
      p_job_id,
      v_estimate.id,
      p_actor_id,
      CASE WHEN p_action = 'approve_estimate' THEN 'approved' ELSE 'rejected' END,
      nullif(trim(coalesce(p_payload ->> 'reason', '')), '')
    );

    UPDATE public.repair_estimates
    SET status = CASE WHEN p_action = 'approve_estimate' THEN 'approved' ELSE 'rejected' END
    WHERE id = v_estimate.id;

    UPDATE public.repair_jobs
    SET status = CASE WHEN p_action = 'approve_estimate' THEN 'approved' ELSE 'rejected' END
    WHERE id = p_job_id;

  ELSIF p_action = 'start_work' THEN
    IF NOT v_is_tech THEN
      RAISE EXCEPTION 'FORBIDDEN: Only assigned technician may start repair work' USING ERRCODE = '42501';
    END IF;
    UPDATE public.repair_jobs SET status = 'in_progress' WHERE id = p_job_id;

  ELSIF p_action = 'complete' THEN
    IF NOT v_is_tech THEN
      RAISE EXCEPTION 'FORBIDDEN: Only assigned technician may complete repair' USING ERRCODE = '42501';
    END IF;
    IF v_job.status <> 'in_progress' THEN
      RAISE EXCEPTION 'ILLEGAL_TRANSITION: Repair must be in_progress before completion' USING ERRCODE = '22023';
    END IF;

    SELECT * INTO v_estimate
    FROM public.repair_estimates
    WHERE repair_job_id = p_job_id AND status = 'approved'
    ORDER BY version DESC
    LIMIT 1;

    IF NOT FOUND THEN
      RAISE EXCEPTION 'ILLEGAL_TRANSITION: Approved estimate required before completion' USING ERRCODE = '22023';
    END IF;

    UPDATE public.repair_jobs
    SET status = 'completed',
        completion_notes = trim(p_payload ->> 'workPerformed'),
        finalized_at = v_now
    WHERE id = p_job_id;

    INSERT INTO public.repair_records (
      repair_job_id, device_id, author_id, business_id, summary, diagnosis,
      work_performed, total_amount_paise, currency, finalized_at
    ) VALUES (
      p_job_id,
      v_job.device_id,
      p_actor_id,
      v_job.business_id,
      trim(p_payload ->> 'summary'),
      coalesce(v_job.diagnosis_notes, v_job.intake_notes),
      trim(p_payload ->> 'workPerformed'),
      v_estimate.total_amount_paise,
      v_estimate.currency,
      v_now
    )
    RETURNING id INTO v_record_id;

    IF p_payload ? 'parts' AND jsonb_typeof(p_payload -> 'parts') = 'array' THEN
      FOR v_part IN SELECT * FROM jsonb_array_elements(p_payload -> 'parts')
      LOOP
        INSERT INTO public.repair_parts (
          repair_job_id, part_name, part_grade, quantity, unit_price_paise, warranty_months
        ) VALUES (
          p_job_id,
          v_part ->> 'partName',
          v_part ->> 'partGrade',
          (v_part ->> 'quantity')::integer,
          (v_part ->> 'unitPricePaise')::integer,
          (v_part ->> 'warrantyMonths')::integer
        );
      END LOOP;
    END IF;

    v_warranty_days := coalesce((p_payload ->> 'warrantyDurationDays')::integer, 0);
    IF v_warranty_days > 0 THEN
      INSERT INTO public.repair_warranties (
        repair_record_id, coverage_summary, duration_days, starts_at, ends_at
      ) VALUES (
        v_record_id,
        coalesce(nullif(trim(coalesce(p_payload ->> 'warrantySummary', '')), ''), 'Standard repair warranty'),
        v_warranty_days,
        v_now,
        v_now + make_interval(days => v_warranty_days)
      );
    END IF;

    INSERT INTO public.notifications (user_id, event_type, title, body, target_url)
    VALUES (
      v_job.customer_id,
      'repair_completed',
      'Repair completed â€” confirmation requested',
      'Your technician marked the repair complete. Please inspect and confirm.',
      '/repairs/' || p_job_id::text
    );

  ELSIF p_action = 'confirm' THEN
    IF NOT v_is_owner THEN
      RAISE EXCEPTION 'FORBIDDEN: Only device owner may confirm completed repair' USING ERRCODE = '42501';
    END IF;
    UPDATE public.repair_jobs SET status = 'customer_confirmed' WHERE id = p_job_id;

  ELSIF p_action = 'cancel' THEN
    IF NOT (v_is_owner OR v_is_tech) THEN
      RAISE EXCEPTION 'FORBIDDEN: Only customer or assigned technician may cancel' USING ERRCODE = '42501';
    END IF;
    UPDATE public.repair_jobs SET status = 'cancelled' WHERE id = p_job_id;

  ELSIF p_action = 'request_correction' THEN
    IF NOT (v_is_owner OR v_actor_role = 'platform_admin') THEN
      RAISE EXCEPTION 'FORBIDDEN: Only owner or platform admin may request correction' USING ERRCODE = '42501';
    END IF;
    UPDATE public.repair_jobs SET status = 'correction_requested' WHERE id = p_job_id;

  ELSIF p_action = 'dispute' THEN
    IF NOT (v_is_owner OR v_actor_role = 'platform_admin') THEN
      RAISE EXCEPTION 'FORBIDDEN: Only owner or platform admin may open dispute' USING ERRCODE = '42501';
    END IF;
    UPDATE public.repair_jobs SET status = 'disputed' WHERE id = p_job_id;
    INSERT INTO public.disputes (device_id, repair_job_id, opened_by, reason)
    VALUES (v_job.device_id, p_job_id, p_actor_id, trim(p_payload ->> 'reason'))
    RETURNING id INTO v_dispute_id;

  ELSE
    RAISE EXCEPTION 'VALIDATION_ERROR: Unknown repair action %', p_action USING ERRCODE = '22023';
  END IF;

  PERFORM public.write_audit_log(
    p_actor_id,
    v_actor_role,
    'repair_job.' || p_action,
    'repair_job',
    p_job_id::text,
    p_request_id,
    jsonb_build_object('from_status', v_job.status, 'dispute_id', v_dispute_id)
  );

  RETURN jsonb_build_object('jobId', p_job_id, 'action', p_action, 'recordId', v_record_id, 'disputeId', v_dispute_id);
END;
$$;

CREATE OR REPLACE FUNCTION public.submit_repair_amendment_tx(
  p_actor_id uuid,
  p_repair_record_id uuid,
  p_reason text,
  p_field_diff jsonb,
  p_request_id text
)
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_actor_role text;
  v_record public.repair_records%ROWTYPE;
  v_amendment_id uuid;
BEGIN
  SELECT role INTO v_actor_role FROM public.profiles WHERE id = p_actor_id;

  SELECT * INTO v_record FROM public.repair_records WHERE id = p_repair_record_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'NOT_FOUND_OR_DENIED' USING ERRCODE = 'P0002';
  END IF;

  IF NOT (v_record.author_id = p_actor_id OR v_actor_role = 'platform_admin') THEN
    RAISE EXCEPTION 'FORBIDDEN: Only original technician or platform_admin may amend finalized repair records'
      USING ERRCODE = '42501';
  END IF;

  INSERT INTO public.repair_amendments (
    amends_record_id, repair_job_id, author_id, author_role, reason, field_diff
  ) VALUES (
    p_repair_record_id, v_record.repair_job_id, p_actor_id, v_actor_role, trim(p_reason), p_field_diff
  )
  RETURNING id INTO v_amendment_id;

  PERFORM public.write_audit_log(
    p_actor_id,
    v_actor_role,
    'repair_record.amended',
    'repair_amendment',
    v_amendment_id::text,
    p_request_id,
    jsonb_build_object('amends_record_id', p_repair_record_id)
  );

  RETURN v_amendment_id;
END;
$$;


-- >>> 202612060004_phase2_hardening.sql
-- ============================================================================
-- FixSpin â€” Phase 2 Migration: Hardening, DB Rate Limiter & Account Anonymization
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
-- 2. Account Anonymization / Deletion (Â§4 Retention Policy)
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


-- >>> 202612060005_phase4_transfers_sharing.sql
-- ============================================================================
-- FixSpin â€” Phase 4 Migration: Ownership Transfers & Scoped Share Links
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

  -- Close prior owner tenure & open new owner tenure atomically (Â§5.5)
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


-- >>> 202612060006_phase6_growth.sql
-- ============================================================================
-- FixSpin â€” Phase 6 Migration: Subscriptions (Unbilled Schema) &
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


-- >>> 202612100001_shop_onboarding_and_razorpay.sql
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


-- >>> 202612100002_account_backup_emails.sql
CREATE TABLE public.profile_contact_emails (
  user_id uuid PRIMARY KEY REFERENCES public.profiles(id) ON DELETE CASCADE,
  email text NOT NULL CHECK (char_length(email) <= 254),
  email_normalized text NOT NULL UNIQUE
    CHECK (email_normalized = lower(trim(email)))
    CHECK (email_normalized ~ '^[^@[:space:]]+@[^@[:space:]]+\.[^@[:space:]]+$'),
  verification_token_hash text,
  verification_expires_at timestamptz,
  verified_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT timezone('utc', now()),
  updated_at timestamptz NOT NULL DEFAULT timezone('utc', now()),
  CHECK (
    (verified_at IS NOT NULL AND verification_token_hash IS NULL AND verification_expires_at IS NULL)
    OR
    (verified_at IS NULL AND verification_token_hash IS NOT NULL AND verification_expires_at IS NOT NULL)
  )
);

ALTER TABLE public.profile_contact_emails ENABLE ROW LEVEL SECURITY;

CREATE POLICY profile_contact_emails_select_own
  ON public.profile_contact_emails FOR SELECT
  TO authenticated
  USING (user_id = auth.uid());

REVOKE ALL ON public.profile_contact_emails FROM anon, authenticated;
GRANT SELECT ON public.profile_contact_emails TO authenticated;
GRANT ALL ON public.profile_contact_emails TO service_role;

CREATE TRIGGER trg_profile_contact_emails_updated_at
  BEFORE UPDATE ON public.profile_contact_emails
  FOR EACH ROW EXECUTE FUNCTION public.touch_updated_at();

CREATE OR REPLACE FUNCTION public.guard_profile_contact_email()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, auth
AS $$
BEGIN
  IF NEW.email_normalized = lower(trim((
    SELECT email FROM auth.users WHERE id = NEW.user_id
  ))) THEN
    RAISE EXCEPTION 'CONFLICT: Backup email must differ from the account sign-in email'
      USING ERRCODE = '23505';
  END IF;

  IF EXISTS (
    SELECT 1 FROM auth.users
    WHERE lower(trim(email)) = NEW.email_normalized AND id <> NEW.user_id
  ) THEN
    RAISE EXCEPTION 'CONFLICT: Backup email is already a sign-in email'
      USING ERRCODE = '23505';
  END IF;

  RETURN NEW;
END;
$$;

CREATE TRIGGER trg_guard_profile_contact_email
  BEFORE INSERT OR UPDATE OF email, email_normalized ON public.profile_contact_emails
  FOR EACH ROW EXECUTE FUNCTION public.guard_profile_contact_email();

CREATE OR REPLACE FUNCTION public.prevent_primary_email_collision()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF NEW.email IS NOT NULL AND EXISTS (
    SELECT 1
    FROM public.profile_contact_emails
    WHERE email_normalized = lower(trim(NEW.email))
  ) THEN
    RAISE EXCEPTION 'CONFLICT: Sign-in email is already registered as a backup contact'
      USING ERRCODE = '23505';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER trg_prevent_primary_email_collision_insert
  BEFORE INSERT ON auth.users
  FOR EACH ROW EXECUTE FUNCTION public.prevent_primary_email_collision();

CREATE TRIGGER trg_prevent_primary_email_collision_update
  BEFORE UPDATE OF email ON auth.users
  FOR EACH ROW EXECUTE FUNCTION public.prevent_primary_email_collision();

