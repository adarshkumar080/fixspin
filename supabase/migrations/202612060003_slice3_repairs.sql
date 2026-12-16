-- ============================================================================
-- FixSpin — Slice 3 Migration: Repair Jobs, Estimates, Approvals, Parts,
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

-- State machine enforcement trigger on repair_jobs (§5.2)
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
-- 7. repair_amendments (append-only linked corrections §5.3)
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
-- 10. Transactional Repair Workflow RPCs (§5.2, §5.3, §5.4)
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
      'Repair completed — confirmation requested',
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
