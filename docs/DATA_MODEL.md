# FixSpin — Data Model Reference

All timestamps are stored in UTC (`timestamptz`) and formatted in local timezone in the UI.
Internal primary keys are `uuid` (`gen_random_uuid()`). All user/device/repair tables enable Row-Level Security (RLS) in the creating migration with default-deny semantics.

---

## 1. `profiles` (Slice 1)
- **Columns:** `id uuid PK REFERENCES auth.users(id) ON DELETE CASCADE`, `role text NOT NULL DEFAULT 'customer' CHECK (role IN ('customer','technician','shop_admin','platform_admin'))`, `display_name text NOT NULL`, `phone_masked text`, `preferred_locale text NOT NULL DEFAULT 'en-IN'`, `preferred_timezone text NOT NULL DEFAULT 'Asia/Kolkata'`, `is_anonymized boolean NOT NULL DEFAULT false`, `deleted_at timestamptz`, `created_at timestamptz NOT NULL DEFAULT now()`, `updated_at timestamptz NOT NULL DEFAULT now()`.
- **Constraints / Triggers:** Trigger prevents non-`platform_admin` from updating `role`.
- **Indexes:** `idx_profiles_role (role)`.
- **RLS Summary:** User can `SELECT` / `UPDATE` (excluding `role`) own profile; `platform_admin` can `SELECT` / `UPDATE` with audit log; shop admins can view basic profile of members in their business.

## 2. `devices` (Slice 1)
- **Columns:** `id uuid PK`, `fixspin_id text NOT NULL UNIQUE`, `region_code text NOT NULL DEFAULT 'IN'`, `category text NOT NULL CHECK (category IN ('smartphone','laptop','tablet','smartwatch','television','appliance','other'))`, `brand text NOT NULL`, `model text NOT NULL`, `model_number text`, `specs jsonb NOT NULL DEFAULT '{}'`, `status text NOT NULL DEFAULT 'active' CHECK (status IN ('active','transferred','disputed','archived'))`, `verification_state text NOT NULL DEFAULT 'owner_declared' CHECK (verification_state IN ('owner_declared','evidence_supported','identifier_matched','technician_inspected','under_review','rejected'))`, `created_by uuid NOT NULL REFERENCES profiles(id)`, `created_at timestamptz NOT NULL DEFAULT now()`, `updated_at timestamptz NOT NULL DEFAULT now()`.
- **Constraints:** `fixspin_id` format check `^FS-[A-Z]{2}-[0-9A-HJKMNP-TV-Z]{4}-[0-9A-HJKMNP-TV-Z]{4}-[0-9A-HJKMNP-TV-Z]$`.
- **Indexes:** `UNIQUE (fixspin_id)`, `idx_devices_created_by (created_by)`, `idx_devices_status (status)`.
- **RLS Summary:** Current owner (`device_ownerships.ended_at IS NULL`) can `SELECT` and update non-identity descriptive fields; granted technician/business can `SELECT` within non-expired, non-revoked grant scope; `platform_admin` can `SELECT` (audit-logged in app layer).

## 3. `device_identifiers` (Slice 1)
- **Columns:** `id uuid PK`, `device_id uuid NOT NULL REFERENCES devices(id) ON DELETE CASCADE`, `identifier_type text NOT NULL CHECK (identifier_type IN ('serial','imei','imei2','mac','other'))`, `ciphertext text NOT NULL`, `iv text NOT NULL`, `auth_tag text NOT NULL`, `key_version text NOT NULL`, `hmac_sha256 text NOT NULL`, `last4 text NOT NULL`, `created_at timestamptz NOT NULL DEFAULT now()`.
- **Indexes:** `idx_device_identifiers_device_id (device_id)`, `idx_device_identifiers_hmac (identifier_type, hmac_sha256)`.
- **RLS Summary:** Owner and granted `view_passport` users can `SELECT` masked metadata (`last4`, `identifier_type`, `key_version` — ciphertext never exposed to browser clients); server-side functions handle encryption/decryption.

## 4. `device_ownerships` (Slice 1)
- **Columns:** `id uuid PK`, `device_id uuid NOT NULL REFERENCES devices(id) ON DELETE CASCADE`, `owner_id uuid NOT NULL REFERENCES profiles(id)`, `acquisition_type text NOT NULL DEFAULT 'manual_registration' CHECK (acquisition_type IN ('manual_registration','transfer','admin_recovery'))`, `started_at timestamptz NOT NULL DEFAULT now()`, `ended_at timestamptz`, `created_at timestamptz NOT NULL DEFAULT now()`.
- **Constraints:** Partial unique index `uidx_device_ownerships_active ON device_ownerships(device_id) WHERE ended_at IS NULL` enforces exactly one current owner per device (§5.5).
- **Indexes:** `idx_device_ownerships_owner_active (owner_id, ended_at)`, `idx_device_ownerships_device (device_id)`.
- **RLS Summary:** User can `SELECT` rows where `owner_id = auth.uid()` (historical ownership visibility only for their own tenure); new owners cannot read previous owners' PII.

## 5. `verification_evidence` (Slice 1)
- **Columns:** `id uuid PK`, `device_id uuid NOT NULL REFERENCES devices(id) ON DELETE CASCADE`, `submitted_by uuid NOT NULL REFERENCES profiles(id)`, `evidence_type text NOT NULL CHECK (evidence_type IN ('invoice','device_photo','box_label','diagnostic_note','other'))`, `storage_path text`, `notes text`, `verification_state text NOT NULL DEFAULT 'owner_declared'`, `reviewed_by uuid REFERENCES profiles(id)`, `reviewed_at timestamptz`, `created_at timestamptz NOT NULL DEFAULT now()`.
- **Indexes:** `idx_verification_evidence_device (device_id)`, `idx_verification_evidence_submitted (submitted_by)`.
- **RLS Summary:** Owner can `SELECT` / `INSERT` for owned devices; `platform_admin` can `SELECT` / `UPDATE` review status.

## 6. `attachments` (Slice 1)
- **Columns:** `id uuid PK`, `owner_id uuid NOT NULL REFERENCES profiles(id)`, `device_id uuid REFERENCES devices(id) ON DELETE CASCADE`, `repair_job_id uuid`, `bucket_id text NOT NULL DEFAULT 'fixspin-private'`, `object_path text NOT NULL UNIQUE`, `mime_type text NOT NULL`, `size_bytes integer NOT NULL CHECK (size_bytes > 0 AND size_bytes <= 10485760)`, `exif_stripped boolean NOT NULL DEFAULT false`, `created_at timestamptz NOT NULL DEFAULT now()`.
- **Indexes:** `idx_attachments_device (device_id)`, `idx_attachments_owner (owner_id)`.
- **RLS Summary:** Private storage only; `SELECT` allowed for uploader, current device owner, or active repair grantee; `INSERT` allowed only for authenticated uploader matching `owner_id = auth.uid()`.

## 7. `audit_logs` (Slice 1)
- **Columns:** `id uuid PK`, `actor_id uuid REFERENCES profiles(id)`, `actor_role text`, `action text NOT NULL`, `target_type text NOT NULL`, `target_id text NOT NULL`, `request_id text NOT NULL`, `metadata jsonb NOT NULL DEFAULT '{}'`, `created_at timestamptz NOT NULL DEFAULT now()`.
- **Constraints / Triggers:** Append-only trigger blocks `UPDATE` and `DELETE`.
- **Indexes:** `idx_audit_logs_target (target_type, target_id)`, `idx_audit_logs_actor (actor_id, created_at DESC)`.
- **RLS Summary:** `platform_admin` can `SELECT`; actors can `SELECT` non-sensitive entries on their own actions; no `UPDATE`/`DELETE` policies; inserts via `SECURITY DEFINER` helper or service-role server layer.

## 8. `businesses` (Slice 2)
- **Columns:** `id uuid PK`, `name text NOT NULL`, `city text`, `region_code text NOT NULL DEFAULT 'IN'`, `status text NOT NULL DEFAULT 'active' CHECK (status IN ('active','suspended'))`, `created_by uuid NOT NULL REFERENCES profiles(id)`, `created_at timestamptz NOT NULL DEFAULT now()`, `updated_at timestamptz NOT NULL DEFAULT now()`.
- **Indexes:** `idx_businesses_created_by (created_by)`.
- **RLS Summary:** Active members can `SELECT` their business; `shop_admin` of that business can `UPDATE`; `platform_admin` can `SELECT` / `UPDATE`.

## 9. `business_members` (Slice 2)
- **Columns:** `id uuid PK`, `business_id uuid NOT NULL REFERENCES businesses(id) ON DELETE CASCADE`, `user_id uuid NOT NULL REFERENCES profiles(id) ON DELETE CASCADE`, `member_role text NOT NULL CHECK (member_role IN ('technician','shop_admin'))`, `status text NOT NULL DEFAULT 'invited' CHECK (status IN ('invited','active','suspended','removed'))`, `invited_by uuid REFERENCES profiles(id)`, `approved_by uuid REFERENCES profiles(id)`, `created_at timestamptz NOT NULL DEFAULT now()`, `updated_at timestamptz NOT NULL DEFAULT now()`.
- **Constraints:** `UNIQUE (business_id, user_id)`.
- **Indexes:** `idx_business_members_user (user_id, status)`, `idx_business_members_business (business_id, status)`.
- **RLS Summary:** Member sees own rows; active `shop_admin` of `business_id` sees and manages members of that business (cannot elevate self to `platform_admin`).

## 10. `access_codes` (Slice 2 — Supporting Table for Device Lookup)
- **Columns:** `id uuid PK`, `device_id uuid NOT NULL REFERENCES devices(id) ON DELETE CASCADE`, `issued_by uuid NOT NULL REFERENCES profiles(id)`, `code_hash text NOT NULL`, `intended_scope text[] NOT NULL DEFAULT ARRAY['view_passport','view_repairs']`, `expires_at timestamptz NOT NULL`, `used_at timestamptz`, `used_by uuid REFERENCES profiles(id)`, `revoked_at timestamptz`, `created_at timestamptz NOT NULL DEFAULT now()`.
- **Indexes:** `idx_access_codes_device (device_id, expires_at)`.
- **RLS Summary:** Device owner can `SELECT` (metadata only) / `INSERT` / revoke; technicians never read `access_codes` directly—validated via server/RPC function returning uniform generic error.

## 11. `access_grants` (Slice 2)
- **Columns:** `id uuid PK`, `device_id uuid NOT NULL REFERENCES devices(id) ON DELETE CASCADE`, `granted_by uuid NOT NULL REFERENCES profiles(id)`, `grantee_type text NOT NULL CHECK (grantee_type IN ('user','business'))`, `grantee_id uuid NOT NULL`, `scope text[] NOT NULL CHECK (scope <@ ARRAY['view_passport','view_repairs','create_repair']::text[])`, `expires_at timestamptz NOT NULL`, `revoked_at timestamptz`, `revoked_by uuid REFERENCES profiles(id)`, `created_at timestamptz NOT NULL DEFAULT now()`.
- **Indexes:** `idx_access_grants_lookup (device_id, grantee_type, grantee_id, revoked_at, expires_at)`, `idx_access_grants_grantee (grantee_type, grantee_id)`.
- **RLS Summary:** Current device owner can `SELECT`, `INSERT`, and revoke (`UPDATE revoked_at`) grants for their owned device; grantee user (or active member of grantee business when `grantee_type = 'business'`) can `SELECT` their active grant. Shop admins do NOT see `'user'` grants issued solely to an individual technician.

## 12. `repair_jobs` (Slice 3)
- **Columns:** `id uuid PK`, `device_id uuid NOT NULL REFERENCES devices(id) ON DELETE CASCADE`, `customer_id uuid NOT NULL REFERENCES profiles(id)`, `technician_id uuid REFERENCES profiles(id)`, `business_id uuid REFERENCES businesses(id)`, `grant_id uuid NOT NULL REFERENCES access_grants(id)`, `status text NOT NULL DEFAULT 'created' CHECK (status IN ('created','diagnosed','estimate_sent','approved','rejected','in_progress','completed','customer_confirmed','disputed','correction_requested','cancelled'))`, `intake_notes text NOT NULL`, `diagnosis_notes text`, `completion_notes text`, `currency text NOT NULL DEFAULT 'INR'`, `finalized_at timestamptz`, `created_at timestamptz NOT NULL DEFAULT now()`, `updated_at timestamptz NOT NULL DEFAULT now()`.
- **Indexes:** `idx_repair_jobs_device (device_id, created_at DESC)`, `idx_repair_jobs_tech (technician_id, status)`, `idx_repair_jobs_customer (customer_id, status)`.
- **RLS Summary:** Current device owner / `customer_id` can `SELECT`; assigned technician or scoped grantee can `SELECT` / `INSERT` within `create_repair` grant; `shop_admin` can assign technician only when grant names the shop. State transitions enforced by DB function `transition_repair_job(...)`.

## 13. `repair_records` (Slice 3 — Immutable Finalized Snapshot)
- **Columns:** `id uuid PK`, `repair_job_id uuid NOT NULL UNIQUE REFERENCES repair_jobs(id) ON DELETE CASCADE`, `device_id uuid NOT NULL REFERENCES devices(id)`, `author_id uuid NOT NULL REFERENCES profiles(id)`, `business_id uuid REFERENCES businesses(id)`, `summary text NOT NULL`, `diagnosis text NOT NULL`, `work_performed text NOT NULL`, `total_amount_paise integer NOT NULL DEFAULT 0 CHECK (total_amount_paise >= 0)`, `currency text NOT NULL DEFAULT 'INR'`, `finalized_at timestamptz NOT NULL DEFAULT now()`, `created_at timestamptz NOT NULL DEFAULT now()`.
- **Constraints / Triggers:** Append-only trigger blocks `UPDATE` and `DELETE`.
- **Indexes:** `idx_repair_records_device (device_id, finalized_at DESC)`.
- **RLS Summary:** Current owner and `view_repairs` grantees can `SELECT`; inserts only via repair completion transition.

## 14. `repair_estimates` (Slice 3)
- **Columns:** `id uuid PK`, `repair_job_id uuid NOT NULL REFERENCES repair_jobs(id) ON DELETE CASCADE`, `version integer NOT NULL CHECK (version >= 1)`, `created_by uuid NOT NULL REFERENCES profiles(id)`, `labor_amount_paise integer NOT NULL CHECK (labor_amount_paise >= 0)`, `parts_amount_paise integer NOT NULL CHECK (parts_amount_paise >= 0)`, `total_amount_paise integer NOT NULL CHECK (total_amount_paise = labor_amount_paise + parts_amount_paise)`, `currency text NOT NULL DEFAULT 'INR'`, `line_items jsonb NOT NULL DEFAULT '[]'`, `notes text`, `status text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','sent','approved','rejected','superseded'))`, `sent_at timestamptz`, `created_at timestamptz NOT NULL DEFAULT now()`.
- **Constraints / Triggers:** `UNIQUE (repair_job_id, version)`; trigger blocks updating price/items once `status <> 'draft'` (estimates are immutable once `estimate_sent`).
- **Indexes:** `idx_repair_estimates_job (repair_job_id, version DESC)`.
- **RLS Summary:** Visible to device owner and assigned technician/granted shop.

## 15. `repair_approvals` (Slice 3)
- **Columns:** `id uuid PK`, `repair_job_id uuid NOT NULL REFERENCES repair_jobs(id) ON DELETE CASCADE`, `estimate_id uuid NOT NULL REFERENCES repair_estimates(id)`, `customer_id uuid NOT NULL REFERENCES profiles(id)`, `decision text NOT NULL CHECK (decision IN ('approved','rejected'))`, `reason text`, `decided_at timestamptz NOT NULL DEFAULT now()`.
- **Constraints / Triggers:** Append-only trigger blocks `UPDATE` and `DELETE`.
- **Indexes:** `idx_repair_approvals_job (repair_job_id, decided_at DESC)`.
- **RLS Summary:** Current device owner can `INSERT` for `estimate_sent` jobs; owner and assigned technician can `SELECT`.

## 16. `repair_parts` (Slice 3)
- **Columns:** `id uuid PK`, `repair_job_id uuid NOT NULL REFERENCES repair_jobs(id) ON DELETE CASCADE`, `part_name text NOT NULL`, `part_grade text NOT NULL CHECK (part_grade IN ('oem','aftermarket','refurbished','pulled','unknown'))`, `quantity integer NOT NULL DEFAULT 1 CHECK (quantity > 0)`, `unit_price_paise integer NOT NULL DEFAULT 0 CHECK (unit_price_paise >= 0)`, `warranty_months integer NOT NULL DEFAULT 0 CHECK (warranty_months >= 0)`, `created_at timestamptz NOT NULL DEFAULT now()`.
- **Indexes:** `idx_repair_parts_job (repair_job_id)`.
- **RLS Summary:** Owner and scoped technician/shop can `SELECT`; assigned technician can `INSERT` before finalization.

## 17. `repair_warranties` (Slice 3)
- **Columns:** `id uuid PK`, `repair_record_id uuid NOT NULL REFERENCES repair_records(id) ON DELETE CASCADE`, `coverage_summary text NOT NULL`, `duration_days integer NOT NULL CHECK (duration_days >= 0)`, `starts_at timestamptz NOT NULL`, `ends_at timestamptz NOT NULL`, `created_at timestamptz NOT NULL DEFAULT now()`.
- **Indexes:** `idx_repair_warranties_record (repair_record_id)`.
- **RLS Summary:** Same visibility as `repair_records`.

## 18. `repair_amendments` (Slice 3)
- **Columns:** `id uuid PK`, `amends_record_id uuid NOT NULL REFERENCES repair_records(id) ON DELETE RESTRICT`, `repair_job_id uuid NOT NULL REFERENCES repair_jobs(id)`, `author_id uuid NOT NULL REFERENCES profiles(id)`, `author_role text NOT NULL`, `reason text NOT NULL`, `field_diff jsonb NOT NULL`, `created_at timestamptz NOT NULL DEFAULT now()`.
- **Constraints / Triggers:** Append-only trigger blocks `UPDATE` and `DELETE`.
- **Indexes:** `idx_repair_amendments_record (amends_record_id, created_at ASC)`.
- **RLS Summary:** Same `SELECT` visibility as `repair_records`; `INSERT` only by original technician or `platform_admin` with non-empty `reason`.

## 19. `disputes` (Slice 3)
- **Columns:** `id uuid PK`, `device_id uuid NOT NULL REFERENCES devices(id)`, `repair_job_id uuid REFERENCES repair_jobs(id)`, `opened_by uuid NOT NULL REFERENCES profiles(id)`, `reason text NOT NULL`, `status text NOT NULL DEFAULT 'open' CHECK (status IN ('open','under_review','resolved','dismissed'))`, `resolution_notes text`, `resolved_by uuid REFERENCES profiles(id)`, `resolved_at timestamptz`, `created_at timestamptz NOT NULL DEFAULT now()`, `updated_at timestamptz NOT NULL DEFAULT now()`.
- **Indexes:** `idx_disputes_status (status, created_at DESC)`, `idx_disputes_device (device_id)`.
- **RLS Summary:** `opened_by`, current device owner, assigned technician, and `platform_admin` can `SELECT`; owner/customer can `INSERT`; only `platform_admin` can resolve (`UPDATE`).

## 20. `notifications` (Slice 3)
- **Columns:** `id uuid PK`, `user_id uuid NOT NULL REFERENCES profiles(id) ON DELETE CASCADE`, `event_type text NOT NULL`, `title text NOT NULL`, `body text NOT NULL`, `target_url text`, `read_at timestamptz`, `created_at timestamptz NOT NULL DEFAULT now()`.
- **Indexes:** `idx_notifications_user (user_id, read_at, created_at DESC)`.
- **RLS Summary:** User can `SELECT` / `UPDATE` (`read_at`) only own rows.

## 21. `ownership_transfers` (Phase 4 — Deferred)
- **Columns:** `id uuid PK`, `device_id uuid NOT NULL REFERENCES devices(id)`, `from_owner_id uuid NOT NULL REFERENCES profiles(id)`, `to_email_hash text NOT NULL`, `to_user_id uuid REFERENCES profiles(id)`, `token_hash text NOT NULL UNIQUE`, `status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','accepted','expired','cancelled','disputed'))`, `expires_at timestamptz NOT NULL`, `completed_at timestamptz`, `created_at timestamptz NOT NULL DEFAULT now()`.
- **Indexes:** `idx_transfers_device (device_id, status)`.
- **RLS Summary:** Initiator and intended recipient can `SELECT`; acceptance runs in a single DB transaction closing `device_ownerships.ended_at` and revoking prior owner grants/access.

## 22. `share_links` (Phase 4 — Deferred)
- **Columns:** `id uuid PK`, `device_id uuid NOT NULL REFERENCES devices(id) ON DELETE CASCADE`, `created_by uuid NOT NULL REFERENCES profiles(id)`, `token_hash text NOT NULL UNIQUE`, `scope text[] NOT NULL`, `expires_at timestamptz NOT NULL`, `revoked_at timestamptz`, `created_at timestamptz NOT NULL DEFAULT now()`.
- **Indexes:** `idx_share_links_device (device_id, revoked_at)`.
- **RLS Summary:** Current owner manages own device's share links; public resolution uses server-side token-hash lookup returning only masked non-PII passport/repair summaries.

## 23. `subscriptions` (Phase 6 — Deferred)
- **Columns:** `id uuid PK`, `subject_type text NOT NULL CHECK (subject_type IN ('user','business'))`, `subject_id uuid NOT NULL`, `plan_code text NOT NULL CHECK (plan_code IN ('customer_free','technician_pro','repair_business','enterprise'))`, `status text NOT NULL`, `current_period_end timestamptz`, `created_at timestamptz NOT NULL DEFAULT now()`, `updated_at timestamptz NOT NULL DEFAULT now()`.
- **Indexes:** `idx_subscriptions_subject (subject_type, subject_id)`.
- **RLS Summary:** Subject user or `shop_admin` can `SELECT`; billing webhooks/admin manage state.

## 24. `razorpay_subscriptions` (Billing Provider Mapping)
- **Columns:** `id uuid PK`, `subject_type text CHECK (subject_type IN ('user','business'))`, `subject_id uuid`, `plan_code text CHECK (plan_code IN ('technician_pro','repair_business'))`, `razorpay_subscription_id text UNIQUE`, `status text`, `created_at timestamptz`, `updated_at timestamptz`.
- **Constraints:** A partial unique index allows at most one non-cancelled Razorpay subscription per subject and plan.
- **RLS Summary:** Subject user, active shop admin, or `platform_admin` can `SELECT`; only server-side billing code can write provider state.

## 25. `profile_contact_emails` (Verified Backup Contact)
- **Columns:** `user_id uuid PK REFERENCES profiles(id) ON DELETE CASCADE`, `email text`, `email_normalized text UNIQUE`, `verification_token_hash text`, `verification_expires_at timestamptz`, `verified_at timestamptz`, `created_at timestamptz`, `updated_at timestamptz`.
- **Constraints:** One optional backup email per account; it must be verified, differ from every sign-in email, and is not an authentication identity.
- **RLS Summary:** Account owner can `SELECT` their row; only authenticated server-side service code can create, verify, or delete it.

## Supporting Operational Tables (Phase 1)
- **`idempotency_keys` (Slice 1):** `key text NOT NULL`, `actor_id uuid NOT NULL`, `endpoint text NOT NULL`, `request_hash text NOT NULL`, `status_code integer NOT NULL`, `response_body jsonb NOT NULL`, `created_at timestamptz NOT NULL DEFAULT now()`, `PRIMARY KEY (actor_id, endpoint, key)`.
- **`rate_limits` (Slice 2):** `bucket_key text PK`, `count integer NOT NULL`, `window_reset_at timestamptz NOT NULL`.
