# FixSpin — Security Architecture, Key Rotation & Incident Response

## 1. Encryption & Key Rotation (§4)
Sensitive device identifiers (serial numbers, IMEIs, MAC addresses) are encrypted at the application layer before hitting Postgres:
- **Cipher:** AES-256-GCM with a fresh CSPRNG 96-bit (`12-byte`) IV per record.
- **AAD:** `key_version` string (e.g., `v1`) is bound as Additional Authenticated Data so ciphertext cannot be replayed across key versions.
- **Exact-match indexing:** `HMAC-SHA256(FIXSPIN_IDENTIFIER_HMAC_KEY, "identifier:" + normalized_identifier)` enables duplicate detection without storing plaintext or exposing deterministic ciphertext.
- **Column-level DB isolation:** `device_identifiers` revokes `SELECT` on `ciphertext`, `iv`, `auth_tag`, and `hmac_sha256` from `anon` and `authenticated` roles; clients can read only `id`, `device_id`, `identifier_type`, `key_version`, `last4`, and `created_at`.

### Rotating `FIXSPIN_ENCRYPTION_KEY`
1. Generate a new 32-byte hex key: `openssl rand -hex 32`.
2. Move the previous active key into `FIXSPIN_ENCRYPTION_KEYS_RETIRED_JSON`, e.g. `{"v1":"<old-64-hex>"}`.
3. Set `FIXSPIN_ENCRYPTION_KEY=<new-64-hex>` and `FIXSPIN_ENCRYPTION_KEY_VERSION=v2`.
4. Deploy the server configuration; new writes encrypt under `v2`, while reads seamlessly decrypt `v1` records using `retiredKeys`.
5. Run a server-side batch re-encryption job iterating `WHERE key_version = 'v1'` in batches of 500, re-encrypting under `v2`, and verifying auth tags before retiring `v1` from `FIXSPIN_ENCRYPTION_KEYS_RETIRED_JSON`.
6. Record the rotation event in `audit_logs` (operator ID, timestamp, batch count — never key material or plaintext identifiers).

## 2. Backup & Recovery
- Enable Supabase Point-in-Time Recovery (PITR) and automated daily encrypted Postgres snapshots in production.
- Store `FIXSPIN_ENCRYPTION_KEY` and `FIXSPIN_IDENTIFIER_HMAC_KEY` in a separate secret manager (AWS Secrets Manager / Vault / Doppler), **isolated** from database backups so a DB backup alone cannot decrypt serial/IMEI values.
- Test restoration quarterly into a staging environment and verify `repair_records` / `audit_logs` integrity triggers remain active post-restore.

## 3. Incident Response Runbook
1. **Suspected Key Compromise:** Immediately rotate `FIXSPIN_ENCRYPTION_KEY` (and `FIXSPIN_IDENTIFIER_HMAC_KEY` if HMAC compromised, recomputing `hmac_sha256` during batch rotation). Revoke active `access_codes` and `share_links`.
2. **Unauthorized Access / Suspicious Lookup Spike:** Inspect `audit_logs` and `rate_limits`, suspend compromised `business_members` or `access_grants`, and force session revocation via Supabase Auth Admin API.
3. **Data Breach Notification:** Follow applicable Indian DPDP Act / CERT-In incident timelines with legal counsel; never claim automated legal compliance in product messaging.
4. **Post-Incident Audit:** Run full cross-role RLS test suite (`supabase test db` and Vitest PGlite security suite) before re-enabling traffic.

## 4. Authentication CAPTCHA & Billing Setup
- Configure a Cloudflare Turnstile site key and secret, then enable CAPTCHA in Supabase Auth with that key pair. Set `NEXT_PUBLIC_TURNSTILE_SITE_KEY` for the web app and `EXPO_PUBLIC_TURNSTILE_SITE_KEY` for mobile. The secret belongs only in Supabase Auth settings.
- Add the deployed `/reset-password` URL to Supabase Auth's allowed redirect URLs. Keep email confirmation enabled for new accounts.
- Configure SMTP server credentials (`SMTP_HOST`, `SMTP_PORT`, `SMTP_USER`, `SMTP_PASS`, `EMAIL_FROM`) to deliver backup contact verification links. An account has one sign-in email and at most one separately verified backup contact; the backup address cannot sign in.
- Shop signup creates a normal authenticated user first. Shop privileges are granted only by the authenticated `onboard_shop_account_tx` transaction, which creates the business and active owner membership atomically.
- Create Razorpay monthly subscription plans for ₹249 and ₹699, then set the public key ID, server-only key secret, both plan IDs, and a webhook secret in the environment. Configure the Razorpay webhook endpoint as `/api/payments/razorpay/webhook` and subscribe to `subscription.activated`, `subscription.charged`, `subscription.halted`, `subscription.cancelled`, `subscription.completed`, `subscription.pending`, `subscription.authenticated`, and `subscription.paused`.
- Test with Razorpay test credentials before switching to live credentials. The app creates subscriptions for up to 100 billing cycles; only verified webhook events update FixSpin subscription status.
