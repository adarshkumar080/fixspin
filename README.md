# FixSpin

> **Every device. One identity. Every repair recorded.**

FixSpin is an independent digital device-identity and repair-passport platform starting with smartphones and laptops in India (`INR`, `en-IN`, `Asia/Kolkata` defaults; region/currency/timezone are config-driven).

> **Honest Positioning:** FixSpin is an independent record and workflow platform. It is **not** a government registry, manufacturer database, diagnostic tool, or guarantee of legal ownership, authenticity, or device condition.

---

## Repository Structure

- `apps/web` — Next.js 15 (App Router, React 19, strict TypeScript, Tailwind CSS v4) web app, MongoDB backend, GridFS private attachments, scrypt + HttpOnly cookie session auth, and HMAC Human Check anti-bot challenge
- `apps/mobile` — Expo / React Native app sharing `@fixspin/shared` schemas and scanner validation
- `packages/shared` — Shared Zod schemas, CSPRNG FixSpin ID generator + GF(32) check char, AES-256-GCM + HMAC-SHA256 crypto helpers, EXIF stripper, repair state machine, and untrusted QR/barcode classifier
- `docs/` — [DECISIONS.md](docs/DECISIONS.md), [DATA_MODEL.md](docs/DATA_MODEL.md), [PRIVACY.md](docs/PRIVACY.md), [SECURITY.md](docs/SECURITY.md)

---

## Hackathon Quickstart (MongoDB Atlas — Zero Docker Required)

1. Install dependencies:
   ```bash
   pnpm install
   ```
2. Copy `.env.example` to `apps/web/.env.local` and configure:
   - `MONGODB_URI` (your MongoDB Atlas `mongodb+srv://...` connection string with your real database password)
   - `MONGODB_DB_NAME=fixspin`
   - Generate 32-byte hex keys for encryption, HMAC, and session signing:
     ```bash
     node -e "const c=require('crypto'); console.log('FIXSPIN_SESSION_SECRET='+c.randomBytes(32).toString('hex')); console.log('FIXSPIN_ENCRYPTION_KEY='+c.randomBytes(32).toString('hex')); console.log('FIXSPIN_IDENTIFIER_HMAC_KEY='+c.randomBytes(32).toString('hex'))"
     ```
   Indexes on `users`, `sessions`, `devices`, `device_identifiers`, `device_ownerships`, `access_codes`, `access_grants`, `repair_jobs`, `repair_records`, `repair_amendments`, `disputes`, `ownership_transfers`, `share_links`, `rate_limits`, and `audit_logs` are created automatically on first connection via `ensureIndexes(db)`.
3. Start the web app:
   ```bash
   pnpm dev
   ```
   Open [http://localhost:3000](http://localhost:3000) (installable on Android/iOS via browser "Add to Home Screen").

### Mobile App (Expo / React Native)
1. Start the FixSpin API server (`pnpm dev` or `pnpm --filter @fixspin/web start`).
2. Start Expo:
   ```bash
   pnpm --filter @fixspin/mobile start
   ```
3. Scan the Expo QR code on your Android/iOS phone with **Expo Go**, tap the **Server URL** option on the sign-in screen, and enter your machine's LAN URL (for example `http://192.168.1.10:3000`).

---

## Verification Commands

```bash
pnpm -r typecheck        # TypeScript strict checks across shared, web, mobile
pnpm -r lint             # ESLint across all packages
pnpm -r test             # Vitest unit, crypto, scanner, and MongoDB service/security suites
pnpm build               # Next.js production build
pnpm --filter @fixspin/web test:e2e   # Playwright smoke tests
```
