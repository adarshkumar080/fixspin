# FixSpin

> **Every device. One identity. Every repair recorded.**

FixSpin is an independent digital device-identity and repair-passport platform starting with smartphones and laptops in India (`INR`, `en-IN`, `Asia/Kolkata` defaults; region/currency/timezone are config-driven).

> **Honest Positioning:** FixSpin is an independent record and workflow platform. It is **not** a government registry, manufacturer database, diagnostic tool, or guarantee of legal ownership, authenticity, or device condition.

---

## Repository Structure

- `apps/web` — Next.js 15 (App Router, React 19, strict TypeScript, Tailwind CSS v4) web app & API routes
- `apps/mobile` — Expo / React Native app sharing `@fixspin/shared` schemas and scanner validation
- `packages/shared` — Shared Zod schemas, CSPRNG FixSpin ID generator + GF(32) check char, AES-256-GCM + HMAC-SHA256 crypto helpers, EXIF stripper, repair state machine, and untrusted QR/barcode classifier
- `supabase/` — Postgres migrations (`supabase/migrations/`), single-file combined schema (`supabase/schema_all_in_one.sql`), pgTAP RLS tests (`supabase/tests/`), and fictional dev seed (`supabase/seed.sql`)
- `docs/` — [DECISIONS.md](docs/DECISIONS.md), [DATA_MODEL.md](docs/DATA_MODEL.md), [PRIVACY.md](docs/PRIVACY.md), [SECURITY.md](docs/SECURITY.md)

---

## Hackathon Quickstart (No Docker Required)

### Option A — Hosted Supabase (Recommended — Zero Docker)
1. Install dependencies:
   ```bash
   pnpm install
   ```
2. Create a free project at [supabase.com/dashboard](https://supabase.com/dashboard).
3. Apply the database schema using **either**:
   - **Dashboard SQL Editor (no CLI needed):** Open **SQL Editor → New query**, paste [`supabase/schema_all_in_one.sql`](supabase/schema_all_in_one.sql), and click **Run**.
   - **OR Supabase CLI:**
     ```bash
     npx supabase login
     npx supabase link --project-ref <your-project-ref>
     npx supabase db push
     ```
4. Copy `.env.example` to `apps/web/.env.local` and fill in your Supabase **Project URL**, **anon key**, and **service_role key** (from **Project Settings → API**), plus two generated 32-byte hex keys:
   ```bash
   node -e "const c=require('crypto'); console.log('FIXSPIN_ENCRYPTION_KEY='+c.randomBytes(32).toString('hex')); console.log('FIXSPIN_IDENTIFIER_HMAC_KEY='+c.randomBytes(32).toString('hex'))"
   ```
5. Start the web app:
   ```bash
   pnpm dev
   ```
   Open [http://localhost:3000](http://localhost:3000).

### Option B — Local Supabase (Optional, Requires Docker Desktop + WSL2)
1. Ensure Docker Desktop is running, then start local Supabase:
   ```bash
   npx supabase start
   ```
2. Copy the printed `API URL`, `ANON_KEY`, and `SERVICE_ROLE_KEY` into `apps/web/.env.local` and run `pnpm dev`.

---

## Verification Commands

```bash
pnpm -r typecheck        # TypeScript strict checks across shared, web, mobile
pnpm -r lint             # ESLint across all packages
pnpm -r test             # Vitest unit, crypto, scanner, and PGlite Postgres RLS suites
pnpm build               # Next.js production build
pnpm --filter @fixspin/web test:e2e   # Playwright smoke tests
```
