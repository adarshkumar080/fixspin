import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { PGlite } from "@electric-sql/pglite";
import { generateAccessCode, hashAccessCode } from "@fixspin/shared/crypto";
import {
  asAuthenticatedUser,
  bootTestPostgres,
  createTestUser
} from "@/lib/__tests__/pglite-helper";
import { registerDeviceWithRetry, type DeviceTxPort } from "@/lib/services/device-service";
import { lookupDeviceWithAccessCode, type LookupTxPort } from "@/lib/services/access-service";
import { clearDevRateLimitBuckets, enforceRateLimit } from "@/lib/rate-limit";

const OWNER_ID = "11111111-1111-4111-8111-111111111111";
const CUSTOMER2_ID = "22222222-2222-4222-8222-222222222222";
const TECH_ID = "33333333-3333-4333-8333-333333333333";
const SHOP_ADMIN_ID = "44444444-4444-4444-8444-444444444444";

describe("Slice 2 — Access Codes, Scoped Expiring Grants, Shop Isolation & RLS", () => {
  let db: PGlite;
  let deviceId: string;
  let fixspinId: string;
  let businessId: string;

  beforeEach(async () => {
    clearDevRateLimitBuckets();
    process.env.FIXSPIN_ENCRYPTION_KEY =
      "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";
    process.env.FIXSPIN_IDENTIFIER_HMAC_KEY =
      "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
    process.env.FIXSPIN_ENCRYPTION_KEY_VERSION = "v1";

    db = await bootTestPostgres([
      "202612060001_slice1_foundation.sql",
      "202612060002_slice2_access.sql"
    ]);

    await createTestUser(db, { id: OWNER_ID, email: "owner@test.in", displayName: "Owner" });
    await createTestUser(db, {
      id: CUSTOMER2_ID,
      email: "cust2@test.in",
      displayName: "Customer2"
    });
    await createTestUser(db, {
      id: TECH_ID,
      email: "tech@test.in",
      displayName: "Tech",
      role: "technician"
    });
    await createTestUser(db, {
      id: SHOP_ADMIN_ID,
      email: "shop@test.in",
      displayName: "ShopAdmin",
      role: "shop_admin"
    });

    const txPort: DeviceTxPort = {
      async registerDeviceTx(params) {
        const res = await db.query<{ id: string }>(
          `SELECT public.register_device_tx($1::uuid, $2, $3, $4, $5, $6, $7, $8::jsonb, $9::jsonb, $10) AS id`,
          [
            params.actorId,
            params.fixspinId,
            params.regionCode,
            params.category,
            params.brand,
            params.model,
            params.modelNumber,
            JSON.stringify(params.specs),
            JSON.stringify(params.encryptedIdentifiers),
            params.requestId
          ]
        );
        return res.rows[0]!.id;
      }
    };

    const reg = await registerDeviceWithRetry({
      txPort,
      actorId: OWNER_ID,
      actorRole: "customer",
      requestId: "req-s2-init",
      rawInput: {
        category: "laptop",
        brand: "Dell",
        model: "XPS 13",
        identifiers: [{ identifierType: "serial", value: "DXPS99887766" }]
      }
    });
    deviceId = reg.deviceId;
    fixspinId = reg.fixspinId;

    const bizRes = await db.query<{ id: string }>(
      `SELECT public.create_business_tx($1::uuid, $2, $3, $4, $5) AS id`,
      [SHOP_ADMIN_ID, "FixLab Bengaluru", "Bengaluru", "IN", "req-s2-biz"]
    );
    businessId = bizRes.rows[0]!.id;

    await db.query(
      `INSERT INTO public.business_members (business_id, user_id, member_role, status, invited_by, approved_by)
       VALUES ($1, $2, 'technician', 'active', $3, $3)`,
      [businessId, TECH_ID, SHOP_ADMIN_ID]
    );
  });

  afterEach(async () => {
    if (db) await db.close();
  });

  function makeLookupPort(): LookupTxPort {
    return {
      async redeemAccessCodeTx(params) {
        const res = await db.query<{ id: string }>(
          `SELECT public.redeem_access_code_tx($1::uuid, $2, $3, $4, $5::uuid, $6, $7) AS id`,
          [
            params.actorId,
            params.fixspinId,
            params.codeHash,
            params.granteeType,
            params.granteeId,
            params.grantHours,
            params.requestId
          ]
        );
        return res.rows[0]!.id;
      }
    };
  }

  it("denies technician with no grant, redeems one-time code safely, and prevents shop admin leakage", async () => {
    // 1. Technician sees 0 devices before grant
    const initialRows = await asAuthenticatedUser(db, TECH_ID, async (tx) => {
      return (await tx.query(`SELECT id FROM public.devices`)).rows;
    });
    expect(initialRows).toHaveLength(0);

    // 2. Owner issues an access code
    const code = generateAccessCode();
    const codeHash = hashAccessCode(code, process.env.FIXSPIN_IDENTIFIER_HMAC_KEY!);
    await asAuthenticatedUser(db, OWNER_ID, async (tx) => {
      await tx.query(
        `INSERT INTO public.access_codes (device_id, issued_by, code_hash, intended_scope, expires_at)
         VALUES ($1, $2, $3, ARRAY['view_passport','view_repairs','create_repair'], timezone('utc', now()) + interval '30 minutes')`,
        [deviceId, OWNER_ID, codeHash]
      );
    });

    // 3. Wrong code, unknown FixSpin ID, and customer role all return identical generic error
    await expect(
      lookupDeviceWithAccessCode({
        txPort: makeLookupPort(),
        actorId: TECH_ID,
        requestId: "req-bad-code",
        rawInput: { fixspinId, accessCode: "0000-0000", grantTarget: "self" }
      })
    ).rejects.toThrow("Not found or access not granted.");

    await expect(
      lookupDeviceWithAccessCode({
        txPort: makeLookupPort(),
        actorId: CUSTOMER2_ID,
        requestId: "req-bad-role",
        rawInput: { fixspinId, accessCode: code, grantTarget: "self" }
      })
    ).rejects.toThrow("Not found or access not granted.");

    // 4. Technician redeems valid code for a personal grant ('user')
    const grantRes = await lookupDeviceWithAccessCode({
      txPort: makeLookupPort(),
      actorId: TECH_ID,
      requestId: "req-good-code",
      rawInput: { fixspinId, accessCode: code, grantTarget: "self" }
    });
    expect(grantRes.fixspinId).toBe(fixspinId);

    // Reusing same one-time code fails with identical generic error
    await expect(
      lookupDeviceWithAccessCode({
        txPort: makeLookupPort(),
        actorId: TECH_ID,
        requestId: "req-reuse-code",
        rawInput: { fixspinId, accessCode: code, grantTarget: "self" }
      })
    ).rejects.toThrow("Not found or access not granted.");

    // 5. Technician now sees device and masked identifier
    const techDevices = await asAuthenticatedUser(db, TECH_ID, async (tx) => {
      return (await tx.query(`SELECT id, fixspin_id FROM public.devices`)).rows;
    });
    expect(techDevices).toHaveLength(1);

    const techIdents = await asAuthenticatedUser(db, TECH_ID, async (tx) => {
      return (await tx.query(`SELECT last4 FROM public.device_identifiers`)).rows;
    });
    expect(techIdents).toEqual([{ last4: "7766" }]);

    // 6. Shop Admin of Tech's shop does NOT see the device (grant is user-only!)
    const shopAdminDevices = await asAuthenticatedUser(db, SHOP_ADMIN_ID, async (tx) => {
      return (await tx.query(`SELECT id FROM public.devices`)).rows;
    });
    expect(shopAdminDevices).toHaveLength(0);

    const shopAdminGrants = await asAuthenticatedUser(db, SHOP_ADMIN_ID, async (tx) => {
      return (await tx.query(`SELECT id FROM public.access_grants`)).rows;
    });
    expect(shopAdminGrants).toHaveLength(0);

    // 7. Immediate revocation by owner blocks technician on the very next query
    await asAuthenticatedUser(db, OWNER_ID, async (tx) => {
      await tx.query(
        `UPDATE public.access_grants SET revoked_at = timezone('utc', now()), revoked_by = $1 WHERE id = $2`,
        [OWNER_ID, grantRes.grantId]
      );
    });

    const afterRevoke = await asAuthenticatedUser(db, TECH_ID, async (tx) => {
      return (await tx.query(`SELECT id FROM public.devices`)).rows;
    });
    expect(afterRevoke).toHaveLength(0);
  });

  it("allows shop admin access when grant explicitly names the shop and enforces expiry + rate limit", async () => {
    const code = generateAccessCode();
    const codeHash = hashAccessCode(code, process.env.FIXSPIN_IDENTIFIER_HMAC_KEY!);
    await db.query(
      `INSERT INTO public.access_codes (device_id, issued_by, code_hash, intended_scope, expires_at)
       VALUES ($1, $2, $3, ARRAY['view_passport','view_repairs'], timezone('utc', now()) + interval '30 minutes')`,
      [deviceId, OWNER_ID, codeHash]
    );

    // Redeem targeting the business
    await lookupDeviceWithAccessCode({
      txPort: makeLookupPort(),
      actorId: TECH_ID,
      requestId: "req-biz-grant",
      rawInput: { fixspinId, accessCode: code, grantTarget: "business", businessId }
    });

    const shopAdminDevices = await asAuthenticatedUser(db, SHOP_ADMIN_ID, async (tx) => {
      return (await tx.query(`SELECT id FROM public.devices`)).rows;
    });
    expect(shopAdminDevices).toHaveLength(1);

    // Expire the grant and confirm RLS blocks immediately
    await db.query(
      `UPDATE public.access_grants SET expires_at = timezone('utc', now()) - interval '1 minute'`
    );
    const afterExpiry = await asAuthenticatedUser(db, SHOP_ADMIN_ID, async (tx) => {
      return (await tx.query(`SELECT id FROM public.devices`)).rows;
    });
    expect(afterExpiry).toHaveLength(0);

    // Rate limit enforcement
    for (let i = 0; i < 3; i++) {
      await enforceRateLimit({ key: "test-lookup-rl", limit: 3, windowSeconds: 60 });
    }
    await expect(
      enforceRateLimit({ key: "test-lookup-rl", limit: 3, windowSeconds: 60 })
    ).rejects.toThrow(/Too many attempts/);
  });
});
