import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Db } from "mongodb";
import { createMemoryMongoDb, seedTestUser } from "@/lib/__tests__/mongo-memory-db";
import {
  getDevicePassportByFixSpinId,
  listMyDevices,
  registerDeviceInMongo,
  updateOwnedDevice
} from "@/lib/services/device-service";
import { issueAccessCode, lookupDeviceInMongo } from "@/lib/services/access-service";
import { createRepairJobInMongo, transitionRepairJobInMongo } from "@/lib/services/repair-service";
import { clearDevRateLimitBuckets, enforceRateLimit } from "@/lib/rate-limit";
import { anonymizeAccountInMongo } from "@/lib/services/account-service";

const activeDbRef: { db: Db | null } = { db: null };

vi.mock("@/lib/db/mongo", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/db/mongo")>();
  return {
    ...actual,
    getDb: async () => activeDbRef.db!,
    runInMongoTransaction: async <T>(fn: (db: Db) => Promise<T>) => fn(activeDbRef.db!)
  };
});

const CUST_A = "11111111-1111-4111-8111-111111111111";
const CUST_B = "22222222-2222-4222-8222-222222222222";
const TECH = "33333333-3333-4333-8333-333333333333";
const SHOP_ADMIN = "44444444-4444-4444-8444-444444444444";
const PLATFORM_ADMIN = "99999999-9999-4999-8999-999999999999";

describe("Phase 2 — Cross-Role Denial Matrix, Rate Limit & Account Anonymization", () => {
  let db: Db;
  let deviceId: string;
  let fixspinId: string;

  beforeEach(async () => {
    clearDevRateLimitBuckets();
    process.env.FIXSPIN_ENCRYPTION_KEY =
      "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";
    process.env.FIXSPIN_IDENTIFIER_HMAC_KEY =
      "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
    process.env.FIXSPIN_ENCRYPTION_KEY_VERSION = "v1";

    db = await createMemoryMongoDb("fixspin_phase2");
    activeDbRef.db = db;

    await seedTestUser(db, { id: CUST_A, email: "a@test.in", displayName: "Customer A" });
    await seedTestUser(db, { id: CUST_B, email: "b@test.in", displayName: "Customer B" });
    await seedTestUser(db, {
      id: TECH,
      email: "tech@test.in",
      displayName: "Tech",
      role: "technician"
    });
    await seedTestUser(db, {
      id: SHOP_ADMIN,
      email: "shop@test.in",
      displayName: "ShopAdmin",
      role: "shop_admin"
    });
    await seedTestUser(db, {
      id: PLATFORM_ADMIN,
      email: "admin@test.in",
      displayName: "PlatformAdmin",
      role: "platform_admin"
    });

    const reg = await registerDeviceInMongo({
      db,
      actorId: CUST_A,
      actorRole: "customer",
      idempotencyKey: null,
      requestId: "req-p2-dev",
      rawInput: { category: "smartphone", brand: "Pixel", model: "8a" }
    });
    deviceId = reg.body.deviceId;
    fixspinId = reg.body.fixspinId;
  });

  it("enforces cross-role and cross-account denial across all non-owner accounts", async () => {
    for (const [actorId, role] of [
      [CUST_B, "customer"],
      [TECH, "technician"],
      [SHOP_ADMIN, "shop_admin"]
    ] as const) {
      const list = await listMyDevices({ db, actorId });
      expect(list.items).toHaveLength(0);

      await expect(
        getDevicePassportByFixSpinId({
          db,
          actorId,
          actorRole: role,
          rawFixSpinId: fixspinId,
          requestId: `req-deny-${role}`
        })
      ).rejects.toThrow("Not found or access not granted.");

      await expect(
        updateOwnedDevice({
          db,
          actorId,
          rawFixSpinId: fixspinId,
          rawInput: { brand: "Hijacked" }
        })
      ).rejects.toThrow("Not found or access not granted.");
    }

    // Platform admin CAN audit-read devices, but cannot mutate another customer's device
    const adminRead = await getDevicePassportByFixSpinId({
      db,
      actorId: PLATFORM_ADMIN,
      actorRole: "platform_admin",
      rawFixSpinId: fixspinId,
      requestId: "req-admin-audit",
      adminReason: "Compliance verification"
    });
    expect(adminRead.accessMode).toBe("platform_admin");

    await expect(
      updateOwnedDevice({
        db,
        actorId: PLATFORM_ADMIN,
        rawFixSpinId: fixspinId,
        rawInput: { brand: "Hijacked" }
      })
    ).rejects.toThrow("Not found or access not granted.");
  });

  it("enforces rate limiting and account anonymization preserving repair records", async () => {
    await enforceRateLimit({ key: "p2:bucket", limit: 2, windowSeconds: 60 });
    await enforceRateLimit({ key: "p2:bucket", limit: 2, windowSeconds: 60 });
    await expect(
      enforceRateLimit({ key: "p2:bucket", limit: 2, windowSeconds: 60 })
    ).rejects.toThrow(/Too many attempts/);

    // Grant access + complete a repair before CUST_A deletes account
    const issued = await issueAccessCode({
      db,
      actorId: CUST_A,
      actorRole: "customer",
      requestId: "req-p2-code",
      rawInput: {
        deviceId,
        scope: ["view_passport", "view_repairs", "create_repair"],
        expiresInMinutes: 60
      }
    });
    const lookup = await lookupDeviceInMongo({
      db,
      actorId: TECH,
      requestId: "req-p2-lookup",
      rawInput: { fixspinId, accessCode: issued.code, grantTarget: "self" }
    });

    const jobRes = await createRepairJobInMongo({
      db,
      actorId: TECH,
      actorRole: "technician",
      idempotencyKey: null,
      requestId: "req-j",
      rawInput: { deviceId, grantId: lookup.grantId, intakeNotes: "Battery swap" }
    });
    const jobId = (jobRes.body as { jobId: string }).jobId;

    await transitionRepairJobInMongo({
      db,
      actorId: TECH,
      actorRole: "technician",
      jobId,
      action: "diagnose",
      rawPayload: { diagnosisNotes: "Battery degraded" },
      requestId: "req-d"
    });
    await transitionRepairJobInMongo({
      db,
      actorId: TECH,
      actorRole: "technician",
      jobId,
      action: "send_estimate",
      rawPayload: {
        laborAmountPaise: 50000,
        partsAmountPaise: 200000,
        lineItems: [{ description: "Battery", kind: "part", amountPaise: 200000 }]
      },
      requestId: "req-e"
    });
    const est = await db
      .collection<{ id: string }>("repair_estimates")
      .findOne({ repairJobId: jobId });
    await transitionRepairJobInMongo({
      db,
      actorId: CUST_A,
      actorRole: "customer",
      jobId,
      action: "approve_estimate",
      rawPayload: { estimateId: est!.id },
      requestId: "req-a"
    });
    await transitionRepairJobInMongo({
      db,
      actorId: TECH,
      actorRole: "technician",
      jobId,
      action: "start_work",
      rawPayload: {},
      requestId: "req-s"
    });
    await transitionRepairJobInMongo({
      db,
      actorId: TECH,
      actorRole: "technician",
      jobId,
      action: "complete",
      rawPayload: { summary: "Battery replaced", workPerformed: "Installed new battery" },
      requestId: "req-c"
    });

    const anonRes = await anonymizeAccountInMongo({
      db,
      actorId: CUST_A,
      requestId: "req-anon"
    });
    expect(anonRes.anonymized).toBe(true);

    const prof = await db
      .collection<{ displayName: string; isAnonymized: boolean }>("users")
      .findOne({ id: CUST_A });
    expect(prof?.displayName).toBe("Deleted user");
    expect(prof?.isAnonymized).toBe(true);

    const activeGrants = await db
      .collection("access_grants")
      .countDocuments({ grantedBy: CUST_A, revokedAt: null });
    expect(activeGrants).toBe(0);

    const repairRecordsCount = await db
      .collection("repair_records")
      .countDocuments({ deviceId });
    expect(repairRecordsCount).toBe(1);
  });
});
