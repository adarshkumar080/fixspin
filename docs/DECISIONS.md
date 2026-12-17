# FixSpin — Architecture & Product Decisions

Format: `Decision | Reason | Date`

- **Workspace is empty; initialize pnpm monorepo (`apps/web`, `packages/shared`, `supabase/`, `docs/`)** | Matches §2 standard layout for empty workspace using pnpm 12.26.0 and Node v26.13.0. | 2026-12-06
- **FixSpin ID format uses `FS-<REGION>-<4_CROCKFORD>-<4_CROCKFORD>-<CHECK>` (e.g., `FS-IN-7K3M-9P2Q-R`)** | 8 Crockford Base32 CSPRNG characters provide exact 40 bits of entropy (matching ≥ 40 bits requirement) and appending a separate Mod-31 Crockford check character catches 100% of single-character typos and adjacent transpositions without reducing entropy below 40 bits. | 2026-12-06
- **Check character uses GF(32) weighted polynomial sum (`x^5 + x^2 + 1`) over Crockford Base32 (`0123456789ABCDEFGHJKMNPQRSTVWXYZ`)** | Over finite field GF(32) with distinct non-zero weights `[1,2,4,8,16,5,10,20]`, all check values `0..31` map to Crockford Base32 and detect 100% of single-character typos and 100% of character transpositions. | 2026-12-06
- **Use application-level AES-256-GCM envelope encryption + HMAC-SHA256 for serial/IMEI** | Satisfies §4 (per-record 12-byte IV/nonce, key version for rotation, HMAC-SHA256 for normalized exact-match lookup without plaintext exposure in DB). | 2026-12-06
- **Store `last4` separately on `device_identifiers`** | Allows UI, logs, and masked passport views to show `••••1234` without decrypting the ciphertext on routine reads. | 2026-12-06
- **Default locale/region/currency/timezone (`IN`, `INR`, `en-IN`, `Asia/Kolkata`) via env/config** | Keeps schema region-agnostic while delivering India-first defaults as specified in §1. | 2026-12-06
- **Create `idempotency_keys`, `access_codes`, and `rate_limits` supporting tables in Phase 1** | Required by §3/§4/§5.4 for transactional idempotency, short-lived technician device lookup codes, and DB-backed rate limiting. | 2026-12-06
- **Include `@electric-sql/pglite` in test devDependencies alongside `supabase/tests/*.sql` pgTAP files** | Docker/Supabase CLI is not pre-installed in this Windows host environment; PGlite enables real Postgres SQL/trigger/RLS testing in Vitest while keeping standard pgTAP tests ready for `supabase test db`. | 2026-12-06
- **Build custom accessible Tailwind + Radix/shadcn-style UI primitives in `apps/web/src/components/ui`** | Keeps bundle lean, avoids external network/registry dependency issues during setup, and satisfies WCAG 2.1 AA focus, labels, and contrast rules. | 2026-12-06
- **Defer `ownership_transfers`, `share_links`, and `subscriptions` table creation to Phase 4 / Phase 6** | Follows §8 phased delivery; tables are fully specified in `docs/DATA_MODEL.md` now and migrated cleanly in Phase 4 (`202612060005`) and Phase 6 (`202612060006`). | 2026-12-06
- **DB-backed `rate_limits` RPC sits between Upstash Redis and local-dev memory fallback** | Provides multi-instance rate limiting against Supabase Postgres even when Upstash Redis is not configured. | 2026-12-06
- **Repair certificate uses print-ready HTML/CSS (`window.print()`) with masked identifiers** | Avoids unconfigured external PDF binary/service dependencies while surfacing honest `"Payment setup required"` gating on `/pricing`. | 2026-12-06
- **Replace Cloudflare Turnstile widget with lightweight HMAC-signed Human Check CAPTCHA (`/api/captcha`) and disable Supabase server-side Turnstile (`[auth.captcha] enabled = false`)** | Eliminates Turnstile test-key banners, third-party script lag on low-end devices, and local/hackathon signup failures while keeping single-use HMAC-signed anti-bot protection and rate limiting. | 2026-12-17

---

## Phase 0 — Dependency & Config Checklist

### Runtime & Tooling
- [x] Node.js `v26.13.0`
- [x] pnpm `12.26.0`
- [x] Git `2.56.0`
- [ ] Docker Desktop / local PostgreSQL (not installed on host — required for `supabase start` and `supabase test db`)
- [ ] Supabase CLI global install or `npx supabase` with Docker running

### Required Environment Variables (`.env.local` in `apps/web` / root `.env`)
- [ ] `NEXT_PUBLIC_SUPABASE_URL`
- [ ] `NEXT_PUBLIC_SUPABASE_ANON_KEY`
- [ ] `SUPABASE_SERVICE_ROLE_KEY` (server-only)
- [ ] `FIXSPIN_ENCRYPTION_KEY` (32-byte hex)
- [ ] `FIXSPIN_IDENTIFIER_HMAC_KEY` (32-byte hex)
- [ ] Optional: `UPSTASH_REDIS_REST_URL` & `UPSTASH_REDIS_REST_TOKEN` (falls back to DB rate limiter / local dev memory limiter)
