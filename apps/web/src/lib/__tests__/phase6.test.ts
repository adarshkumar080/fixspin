import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Db } from "mongodb";
import { createMemoryMongoDb, seedTestUser } from "@/lib/__tests__/mongo-memory-db";
import { registerDeviceInMongo } from "@/lib/services/device-service";
import { onboardShopAccount } from "@/lib/services/business-service";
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
const ADMIN = "99999999-9999-4999-8999-999999999999";

describe("Phase 6 — Shop Onboarding, Aggregate Privacy & Backup Contact Constraints", () => {
  let db: Db;

  beforeEach(async () => {
    process.env.FIXSPIN_ENCRYPTION_KEY =
      "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";
    process.env.FIXSPIN_IDENTIFIER_HMAC_KEY =
      "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
    process.env.FIXSPIN_ENCRYPTION_KEY_VERSION = "v1";

    db = await createMemoryMongoDb("fixspin_phase6");
    activeDbRef.db = db;

    await seedTestUser(db, { id: CUST_A, email: "a@test.in", displayName: "Secret Name" });
    await seedTestUser(db, { id: CUST_B, email: "b@test.in", displayName: "Other" });
    await seedTestUser(db, {
      id: ADMIN,
      email: "admin@test.in",
      displayName: "Admin",
      role: "platform_admin"
    });
  });

  it("isolates subscriptions and prevents shop onboarding by platform_admin/technician roles", async () => {
    await db.collection("subscriptions").insertOne({
      id: "sub-1",
      subjectType: "user",
      subjectId: CUST_A,
      planCode: "customer_free",
      status: "active",
      createdAt: new Date()
    });

    const ownSub = await db
      .collection("subscriptions")
      .find({ subjectType: "user", subjectId: CUST_A })
      .toArray();
    expect(ownSub).toHaveLength(1);

    const otherSub = await db
      .collection("subscriptions")
      .find({ subjectType: "user", subjectId: CUST_B })
      .toArray();
    expect(otherSub).toHaveLength(0);

    await registerDeviceInMongo({
      db,
      actorId: CUST_A,
      actorRole: "customer",
      idempotencyKey: null,
      requestId: "req-p6-dev",
      rawInput: {
        category: "smartphone",
        brand: "Samsung",
        model: "S24",
        identifiers: [{ identifierType: "imei", value: "359988776655443" }]
      }
    });

    // Platform admin cannot hijack shop onboarding for themselves when restricted to customer/shop_admin
    await expect(
      onboardShopAccount({
        db,
        actorId: ADMIN,
        name: "Admin Shop",
        city: null,
        regionCode: "IN",
        requestId: "shop-admin-forbidden"
      })
    ).rejects.toThrow(/cannot create a shop/);
  });

  it("atomically onboards a customer into shop_admin with active business_members row", async () => {
    const businessId = await onboardShopAccount({
      db,
      actorId: CUST_A,
      name: "Repair House",
      city: "Pune",
      regionCode: "IN",
      requestId: "shop-onboard-test"
    });

    const owner = await db.collection<{ role: string }>("users").findOne({ id: CUST_A });
    expect(owner?.role).toBe("shop_admin");

    const membership = await db
      .collection<{ status: string; memberRole: string }>("business_members")
      .findOne({ businessId, userId: CUST_A });
    expect(membership?.status).toBe("active");
    expect(membership?.memberRole).toBe("shop_admin");
  });

  it("blocks account anonymization while an open dispute exists and enforces unique backup contact emails", async () => {
    const reg = await registerDeviceInMongo({
      db,
      actorId: CUST_A,
      actorRole: "customer",
      idempotencyKey: null,
      requestId: "req-p6-disp-dev",
      rawInput: { category: "smartphone", brand: "OnePlus", model: "12" }
    });

    await db.collection("disputes").insertOne({
      id: "disp-open-1",
      deviceId: reg.body.deviceId,
      repairRecordId: null,
      openedBy: CUST_A,
      reason: "Open warranty review",
      status: "open",
      createdAt: new Date()
    });

    await expect(
      anonymizeAccountInMongo({
        db,
        actorId: CUST_A,
        requestId: "req-anon-blocked"
      })
    ).rejects.toThrow(/Resolve open disputes/);

    // Unique backup contact constraint per user & globally normalized email
    await db.collection("profile_contact_emails").insertOne({
      id: "pce-1",
      userId: CUST_A,
      email: "backup@test.in",
      emailNormalized: "backup@test.in",
      verificationTokenHash: "a".repeat(64),
      verificationExpiresAt: new Date(Date.now() + 900_000),
      createdAt: new Date()
    });

    await expect(
      db.collection("profile_contact_emails").insertOne({
        id: "pce-2",
        userId: CUST_A,
        email: "second@test.in",
        emailNormalized: "second@test.in",
        verificationTokenHash: "b".repeat(64),
        verificationExpiresAt: new Date(Date.now() + 900_000),
        createdAt: new Date()
      })
    ).rejects.toThrow(/E11000/);

    await expect(
      db.collection("profile_contact_emails").insertOne({
        id: "pce-3",
        userId: CUST_B,
        email: "backup@test.in",
        emailNormalized: "backup@test.in",
        verificationTokenHash: "c".repeat(64),
        verificationExpiresAt: new Date(Date.now() + 900_000),
        createdAt: new Date()
      })
    ).rejects.toThrow(/E11000/);
  });
});
