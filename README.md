# FixSpin

> **Every device. One identity. Every repair recorded.**

FixSpin is an independent digital device-identity and repair-passport platform starting with smartphones and laptops in India (`INR`, `en-IN`, `Asia/Kolkata` defaults; region/currency/timezone are config-driven).

> **Honest Positioning:** FixSpin is an independent record and workflow platform. It is **not** a government registry, manufacturer database, diagnostic tool, or guarantee of legal ownership, authenticity, or device condition.

---

## Repository Structure

- `apps/web` — Next.js 15 (App Router, React 19, strict TypeScript, Tailwind CSS v4) web app & API routes
- `apps/mobile` — Expo / React Native app sharing `@fixspin/shared` schemas and scanner validation
- `packages/shared` — Shared Zod schemas, CSPRNG FixSpin ID generator + GF(32) check char, AES-256-GCM + HMAC-SHA256 crypto helpers, EXIF stripper, repair state machine, and untrusted QR/barcode classifier
- `supabase/` — Postgres migrations (`supabase/migrations/`), pgTAP RLS tests (`supabase/tests/`), fictional dev seed (`supabase/seed.sql`), and local CLI config (`supabase/config.toml`)
- `docs/` — [DECISIONS.md](docs/DECISIONS.md), [DATA_MODEL.md](docs/DATA_MODEL.md), [PRIVACY.md](docs/PRIVACY.md), [SECURITY.md](docs/SECURITY.md)

---

## Hackathon Quickstart (Local or Hosted Supabase)

### Prerequisites
- Node.js 22+ and `pnpm` (`corepack enable` or `npm i -g pnpm`)
- **For Local Supabase:** Docker Desktop (with WSL2 / virtualization enabled)
- **OR For Hosted Supabase:** A free project at [supabase.com](https://supabase.com) (no Docker required)

### Option A — Local Supabase (Recommended for Offline / Hackathon Demos)
1. Install dependencies:
   ```bash
   pnpm install
   ```
2. Start local Supabase (Postgres, Auth, Storage, Studio):
   ```bash
   npx supabase start
   ```
   This applies all SQL migrations in `supabase/migrations/` automatically and prints your local `API URL` (`http://127.0.0.1:54331`), `anon key`, and `service_role key`.
3. Create `apps/web/.env.local` from `.env.example` and fill in the printed local keys plus two 32-byte hex keys:
   ```bash
   node -e "const c=require('crypto'); console.log('FIXSPIN_ENCRYPTION_KEY='+c.randomBytes(32).toString('hex')); console.log('FIXSPIN_IDENTIFIER_HMAC_KEY='+c.randomBytes(32).toString('hex'))"
   ```
4. Run the web app:
   ```bash
   pnpm dev
   ```
   Open [http://localhost:3000](http://localhost:3000).

### Option B — Hosted Supabase (No Docker Needed)
1. Create a free Supabase project and copy **Project URL**, **anon key**, and **service_role key** into `apps/web/.env.local`.
2. Run the SQL files in `supabase/migrations/` in chronological order via the Supabase SQL Editor (or `npx supabase link && npx supabase db push`).
3. Start the app with `pnpm dev`.

---

## Verification Commands

```bash
pnpm -r typecheck        # TypeScript strict checks across shared, web, mobile
pnpm -r lint             # ESLint across all packages
pnpm -r test             # Vitest unit, crypto, scanner, and PGlite Postgres RLS suites
pnpm build               # Next.js production build
pnpm --filter @fixspin/web test:e2e   # Playwright smoke tests
npx supabase test db     # Full pgTAP RLS suite (requires Docker + local Supabase)
```
