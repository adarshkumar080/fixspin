-- ============================================================================
-- FixSpin — Slice 1 Migration: Foundation, Profiles, Devices, Ownerships,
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
-- Helper: shared append-only trigger for immutable tables (§5.3)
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

-- Prevent self-escalation of profiles.role (§3)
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
-- 8. idempotency_keys (§5.4)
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
-- 9. Transactional Device Registration (§5.4)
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
-- 10. Private Storage Bucket & Policies (§4)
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
