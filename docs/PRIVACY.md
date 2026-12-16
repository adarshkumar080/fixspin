# FixSpin — Privacy, Data Retention & Protection Notes

> **Important Notice:** FixSpin is designed around privacy-by-default engineering practices (purpose limitation, data minimization, encryption at rest, and export/deletion workflows suitable for India's Digital Personal Data Protection (DPDP) Act context). FixSpin does **not** claim legal certification or regulatory compliance; operators must obtain independent legal review before production launch.

## 1. Identifiers & Masking
- Device serial numbers, IMEIs, and MAC addresses are sensitive identifiers.
- Plaintext identifiers are **never** stored in Postgres columns, URLs, QR payloads, logs, analytics events, or PDF filenames.
- Identifiers are encrypted at the application layer with AES-256-GCM (per-record 12-byte IV, `key_version` tag) and accompanied by `HMAC-SHA256(secret, normalized_identifier)` for exact-match duplicate checks and `last4` for masked display (`••••1234`).

## 2. File & Image Handling
- Uploads are stored in private storage buckets (`fixspin-private`) accessed only via authorization-checked, short-lived signed URLs.
- Maximum file size is 10 MB; allowed MIME types are strictly validated (`image/jpeg`, `image/png`, `image/webp`, `application/pdf`).
- JPEG/WebP EXIF metadata (including GPS coordinates and camera serials) is stripped before storage.

## 3. Account Deletion & Retention Policy
- **User Profile PII:** When a user requests account deletion (Phase 2 full workflow), personal profile fields (`display_name`, `phone_masked`, auth linkage) are anonymized (`display_name = 'Deleted user'`, `is_anonymized = true`, `deleted_at = now()`).
- **Repair & Ownership Integrity:** Minimum non-PII repair record data (`repair_records`, `repair_amendments`, `repair_parts`, `device_ownerships` tenure timestamps without personal contact details) is retained where required for ongoing device passport integrity for subsequent owners and repair warranties, displayed as `"Deleted user"`.
- **Audit Logs:** Retained as append-only security records without storing plaintext PII or device identifiers.

## 4. Logging Policy
- Application and audit logs record UTC timestamps, actor ID, action, target type/ID, and correlation `request_id`.
- Passwords, session tokens, access codes, full IMEI/serial numbers, and signed URLs are strictly excluded from logs.
