import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Db } from "mongodb";
import { createMemoryMongoDb, seedTestUser } from "@/lib/__tests__/mongo-memory-db";
import { getDevicePassportByFixSpinId, registerDeviceInMongo } from "@/lib/services/device-service";
import {
  issueAccessCode,
  lookupDeviceInMongo,
  revokeAccessGrant
} from "@/lib/services/access-service";
import { createBusiness, inviteBusinessMember, updateBusinessMemberStatus } from "@/lib/services/business-service";
import { clearDevRateLimitBuckets, enforceRateLimit } from "@/lib/rate-limit";

const activeDbRef: { db: Db | null } = { db: null };

vi.mock("@/lib/db/mongo", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/db/mongo")>();
  return {
    ...actual,
    getDb: async () => activeDbRef.db!,
    runInMongoTransaction: async <T>(fn: (db: Db) => Promise<T>) => fn(activeDbRef.db!)
  };
});

const OWNER_ID = "11111111-1111-4111-8111-111111111111";
const CUSTOMER2_ID = "22222222-2222-4222-8222-222222222222";
const TECH_ID = "33333333-3333-4333-8333-333333333333";
const SHOP_ADMIN_ID = "44444444-4444-4444-8444-444444444444";

describe("Slice 2 — Access Codes, Scoped Expiring Grants, Shop Isolation & Revocation", () => {
  let db: Db;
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

    db = await createMemoryMongoDb("fixspin_slice2");
    activeDbRef.db = db;

    await seedTestUser(db, { id: OWNER_ID, email: "owner@test.in", displayName: "Owner" });
    await seedTestUser(db, { id: CUSTOMER2_ID, email: "cust2@test.in", displayName: "Customer2" });
    await seedTestUser(db, {
      id: TECH_ID,
      email: "tech@test.in",
      displayName: "Tech",
      role: "technician"
    });
    await seedTestUser(db, {
      id: SHOP_ADMIN_ID,
      email: "shop@test.in",
      displayName: "ShopAdmin",
      role: "shop_admin"
    });

    const reg = await registerDeviceInMongo({
      db,
      actorId: OWNER_ID,
      actorRole: "customer",
      idempotencyKey: null,
      requestId: "req-s2-init",
      rawInput: {
        category: "laptop",
        brand: "Dell",
        model: "XPS 13",
        identifiers: [{ identifierType: "serial", value: "DXPS99887766" }]
      }
    });
    deviceId = reg.body.deviceId;
    fixspinId = reg.body.fixspinId;

    const biz = await createBusiness({
      db,
      actorId: SHOP_ADMIN_ID,
      actorRole: "shop_admin",
      requestId: "req-s2-biz",
      rawInput: { name: "FixLab Bengaluru", city: "Bengaluru", regionCode: "IN" }
    });
    businessId = biz.businessId;

    const inv = await inviteBusinessMember({
      db,
      actorId: SHOP_ADMIN_ID,
      actorRole: "shop_admin",
      requestId: "req-s2-inv",
      rawInput: { businessId, userEmail: "tech@test.in", memberRole: "technician" }
    });
    await updateBusinessMemberStatus({
      db,
      actorId: SHOP_ADMIN_ID,
      actorRole: "shop_admin",
      requestId: "req-s2-app",
      rawInput: { memberId: inv.memberId, status: "active" }
    });
  });

  it("denies technician with no grant, redeems one-time code safely, and prevents shop admin leakage", async () => {
    await expect(
      getDevicePassportByFixSpinId({
        db,
        actorId: TECH_ID,
        actorRole: "technician",
        rawFixSpinId: fixspinId,
        requestId: "req-tech-no-grant"
      })
    ).rejects.toThrow("Not found or access not granted.");

    const issued = await issueAccessCode({
      db,
      actorId: OWNER_ID,
      actorRole: "customer",
      requestId: "req-issue",
      rawInput: {
        deviceId,
        scope: ["view_passport", "view_repairs", "create_repair"],
        expiresInMinutes: 30
      }
    });

    await expect(
      lookupDeviceInMongo({
        db,
        actorId: TECH_ID,
        requestId: "req-bad-code",
        rawInput: { fixspinId, accessCode: "0000-0000", grantTarget: "self" }
      })
    ).rejects.toThrow("Not found or access not granted.");

    await expect(
      lookupDeviceInMongo({
        db,
        actorId: CUSTOMER2_ID,
        requestId: "req-bad-role",
        rawInput: { fixspinId, accessCode: issued.code, grantTarget: "self" }
      })
    ).rejects.toThrow("Not found or access not granted.");

    const grantRes = await lookupDeviceInMongo({
      db,
      actorId: TECH_ID,
      requestId: "req-good-code",
      rawInput: { fixspinId, accessCode: issued.code, grantTarget: "self" }
    });
    expect(grantRes.fixspinId).toBe(fixspinId);

    // One-time code reuse fails with identical generic error
    await expect(
      lookupDeviceInMongo({
        db,
        actorId: TECH_ID,
        requestId: "req-reuse-code",
        rawInput: { fixspinId, accessCode: issued.code, grantTarget: "self" }
      })
    ).rejects.toThrow("Not found or access not granted.");

    // Technician now reads device passport with masked identifier
    const techView = await getDevicePassportByFixSpinId({
      db,
      actorId: TECH_ID,
      actorRole: "technician",
      rawFixSpinId: fixspinId,
      requestId: "req-tech-view"
    });
    expect(techView.accessMode).toBe("grant");
    expect(techView.identifiers[0]!.maskedValue).toContain("7766");

    // Shop Admin of Tech's shop does NOT see user-only grant
    await expect(
      getDevicePassportByFixSpinId({
        db,
        actorId: SHOP_ADMIN_ID,
        actorRole: "shop_admin",
        rawFixSpinId: fixspinId,
        requestId: "req-shop-leak-check"
      })
    ).rejects.toThrow("Not found or access not granted.");

    // Immediate revocation by owner blocks technician on the very next query
    await revokeAccessGrant({
      db,
      actorId: OWNER_ID,
      actorRole: "customer",
      grantId: grantRes.grantId,
      requestId: "req-revoke"
    });

    await expect(
      getDevicePassportByFixSpinId({
        db,
        actorId: TECH_ID,
        actorRole: "technician",
        rawFixSpinId: fixspinId,
        requestId: "req-tech-after-revoke"
      })
    ).rejects.toThrow("Not found or access not granted.");
  });

  it("allows shop admin access when grant explicitly names the shop and enforces expiry + rate limit", async () => {
    const issued = await issueAccessCode({
      db,
      actorId: OWNER_ID,
      actorRole: "customer",
      requestId: "req-issue-biz",
      rawInput: {
        deviceId,
        scope: ["view_passport", "view_repairs"],
        expiresInMinutes: 30
      }
    });

    await lookupDeviceInMongo({
      db,
      actorId: TECH_ID,
      requestId: "req-biz-grant",
      rawInput: { fixspinId, accessCode: issued.code, grantTarget: "business", businessId }
    });

    const shopView = await getDevicePassportByFixSpinId({
      db,
      actorId: SHOP_ADMIN_ID,
      actorRole: "shop_admin",
      rawFixSpinId: fixspinId,
      requestId: "req-shop-view"
    });
    expect(shopView.fixspinId).toBe(fixspinId);

    // Expire the grant and confirm immediate block
    await db
      .collection("access_grants")
      .updateMany({}, { $set: { expiresAt: new Date(Date.now() - 60_000) } });

    await expect(
      getDevicePassportByFixSpinId({
        db,
        actorId: SHOP_ADMIN_ID,
        actorRole: "shop_admin",
        rawFixSpinId: fixspinId,
        requestId: "req-shop-expired"
      })
    ).rejects.toThrow("Not found or access not granted.");

    for (let i = 0; i < 3; i++) {
      await enforceRateLimit({ key: "test-lookup-rl", limit: 3, windowSeconds: 60 });
    }
    await expect(
      enforceRateLimit({ key: "test-lookup-rl", limit: 3, windowSeconds: 60 })
    ).rejects.toThrow(/Too many attempts/);
  });
});
