import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Db } from "mongodb";
import { formatFixSpinId, validateFixSpinId } from "@fixspin/shared";
import { createMemoryMongoDb, seedTestUser } from "@/lib/__tests__/mongo-memory-db";
import {
  getDevicePassportByFixSpinId,
  listMyDevices,
  registerDeviceInMongo,
  registerDeviceWithRetry,
  updateOwnedDevice,
  type DeviceTxPort
} from "@/lib/services/device-service";
import { createMongoIdempotencyStore, withIdempotency } from "@/lib/services/idempotency";
import {
  createUserSession,
  getUserFromSessionToken,
  hashPassword,
  revokeSessionToken,
  verifyPassword
} from "@/lib/auth/session";

const activeDbRef: { db: Db | null } = { db: null };

vi.mock("@/lib/db/mongo", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/db/mongo")>();
  return {
    ...actual,
    getDb: async () => activeDbRef.db!,
    runInMongoTransaction: async <T>(fn: (db: Db) => Promise<T>) => fn(activeDbRef.db!)
  };
});

const ALICE_ID = "11111111-1111-4111-8111-111111111111";
const BOB_ID = "22222222-2222-4222-8222-222222222222";
const ADMIN_ID = "99999999-9999-4999-8999-999999999999";

describe("Slice 1 — MongoDB Foundation, Sessions, Roles & Device Registration", () => {
  let db: Db;

  beforeEach(async () => {
    process.env.FIXSPIN_ENCRYPTION_KEY =
      "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";
    process.env.FIXSPIN_IDENTIFIER_HMAC_KEY =
      "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
    process.env.FIXSPIN_ENCRYPTION_KEY_VERSION = "v1";
    process.env.FIXSPIN_SESSION_SECRET =
      "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb";

    db = await createMemoryMongoDb("fixspin_slice1");
    activeDbRef.db = db;

    await seedTestUser(db, { id: ALICE_ID, email: "alice@test.in", displayName: "Alice" });
    await seedTestUser(db, { id: BOB_ID, email: "bob@test.in", displayName: "Bob" });
    await seedTestUser(db, {
      id: ADMIN_ID,
      email: "admin@test.in",
      displayName: "Admin",
      role: "platform_admin"
    });
  });

  it("hashes passwords safely and manages HttpOnly session lifecycle", async () => {
    const hash = hashPassword("FixSpin#2026");
    expect(verifyPassword("FixSpin#2026", hash)).toBe(true);
    expect(verifyPassword("WrongPass!", hash)).toBe(false);

    const session = await createUserSession(db, ALICE_ID);
    const loaded = await getUserFromSessionToken(db, session.token);
    expect(loaded?.id).toBe(ALICE_ID);
    expect(loaded?.role).toBe("customer");

    await revokeSessionToken(db, session.token);
    const afterRevoke = await getUserFromSessionToken(db, session.token);
    expect(afterRevoke).toBeNull();
  });

  it("registers a device atomically with encrypted identifier and isolates it from a second customer", async () => {
    const reg = await registerDeviceInMongo({
      db,
      actorId: ALICE_ID,
      actorRole: "customer",
      idempotencyKey: null,
      requestId: "req-1",
      rawInput: {
        category: "smartphone",
        brand: "Nothing",
        model: "Phone (2)",
        modelNumber: "A065",
        specs: { storage: "256 GB" },
        identifiers: [{ identifierType: "imei", value: "35-123456-789012-3" }]
      }
    });

    expect(validateFixSpinId(reg.body.fixspinId).valid).toBe(true);

    // Alice (owner) reads passport & sees ONLY masked identifier (never ciphertext/hmac)
    const alicePassport = await getDevicePassportByFixSpinId({
      db,
      actorId: ALICE_ID,
      actorRole: "customer",
      rawFixSpinId: reg.body.fixspinId,
      requestId: "req-read-alice"
    });
    expect(alicePassport.fixspinId).toBe(reg.body.fixspinId);
    expect(alicePassport.accessMode).toBe("owner");
    expect(alicePassport.identifiers).toHaveLength(1);
    expect(alicePassport.identifiers[0]!.maskedValue).toContain("0123");
    const serialized = JSON.stringify(alicePassport);
    expect(serialized).not.toContain("351234567890123");
    expect(serialized).not.toContain("ciphertext");
    expect(serialized).not.toContain("hmacSha256");

    // Bob (second customer) sees zero devices and cannot read or update Alice's device
    const bobList = await listMyDevices({ db, actorId: BOB_ID });
    expect(bobList.items).toHaveLength(0);

    await expect(
      getDevicePassportByFixSpinId({
        db,
        actorId: BOB_ID,
        actorRole: "customer",
        rawFixSpinId: reg.body.fixspinId,
        requestId: "req-read-bob"
      })
    ).rejects.toThrow("Not found or access not granted.");

    await expect(
      updateOwnedDevice({
        db,
        actorId: BOB_ID,
        rawFixSpinId: reg.body.fixspinId,
        rawInput: { brand: "Hacked" }
      })
    ).rejects.toThrow("Not found or access not granted.");
  });

  it("retries FixSpin ID generation on collision and remains collision-safe under concurrent calls", async () => {
    const fixedFirst = formatFixSpinId("IN", "23456789");
    const fixedSecond = formatFixSpinId("IN", "3456789A");

    const makeMemoryTxPort = (): DeviceTxPort => ({
      async registerDeviceTx(params) {
        const now = new Date();
        const id = `dev-${params.fixspinId}-${Math.random()}`;
        await db.collection("devices").insertOne({
          id,
          fixspinId: params.fixspinId,
          regionCode: params.regionCode,
          category: params.category,
          brand: params.brand,
          model: params.model,
          modelNumber: params.modelNumber,
          specs: params.specs,
          status: "active",
          verificationState: "unverified",
          createdBy: params.actorId,
          createdAt: now,
          updatedAt: now
        });
        return id;
      }
    });

    await registerDeviceWithRetry({
      txPort: makeMemoryTxPort(),
      actorId: ALICE_ID,
      actorRole: "customer",
      requestId: "req-seed",
      idGenerator: () => fixedFirst,
      rawInput: { category: "laptop", brand: "Lenovo", model: "ThinkPad X1" }
    });

    let calls = 0;
    const second = await registerDeviceWithRetry({
      txPort: makeMemoryTxPort(),
      actorId: BOB_ID,
      actorRole: "customer",
      requestId: "req-retry",
      idGenerator: () => {
        calls += 1;
        return calls === 1 ? fixedFirst : fixedSecond;
      },
      rawInput: { category: "smartphone", brand: "Apple", model: "iPhone 15" }
    });

    expect(calls).toBe(2);
    expect(second.fixspinId).toBe(fixedSecond);

    const batch = await Promise.all(
      Array.from({ length: 15 }, (_, idx) =>
        registerDeviceInMongo({
          db,
          actorId: idx % 2 === 0 ? ALICE_ID : BOB_ID,
          actorRole: "customer",
          idempotencyKey: null,
          requestId: `req-concurrent-${idx}`,
          rawInput: { category: "smartphone", brand: "Brand", model: `Model ${idx}` }
        })
      )
    );
    const uniqueIds = new Set(batch.map((b) => b.body.fixspinId));
    expect(uniqueIds.size).toBe(15);
  });

  it("blocks non-customer device registration and duplicate active ownership", async () => {
    await expect(
      registerDeviceInMongo({
        db,
        actorId: ADMIN_ID,
        actorRole: "platform_admin",
        idempotencyKey: null,
        requestId: "req-bad-role",
        rawInput: { category: "smartphone", brand: "Test", model: "X" }
      })
    ).rejects.toThrow(/Only customer accounts/);

    const reg = await registerDeviceInMongo({
      db,
      actorId: ALICE_ID,
      actorRole: "customer",
      idempotencyKey: null,
      requestId: "req-own",
      rawInput: { category: "tablet", brand: "Samsung", model: "Tab S9" }
    });

    // Partial unique index enforces 1 active owner per device
    await expect(
      db.collection("device_ownerships").insertOne({
        id: "dup-own-1",
        deviceId: reg.body.deviceId,
        ownerId: BOB_ID,
        acquisitionType: "manual_registration",
        startedAt: new Date(),
        endedAt: null,
        createdAt: new Date()
      })
    ).rejects.toThrow(/E11000/);
  });

  it("enforces Idempotency-Key replay and rejects mismatched payload reuse", async () => {
    const store = createMongoIdempotencyStore(db);

    let execCount = 0;
    const first = await withIdempotency({
      store,
      actorId: ALICE_ID,
      endpoint: "POST:/api/devices",
      idempotencyKey: "idem-123",
      payload: { brand: "Apple" },
      execute: async () => {
        execCount += 1;
        return { statusCode: 201, body: { fixspinId: "FS-IN-2345-6789-H" } };
      }
    });
    expect(first.replayed).toBe(false);
    expect(execCount).toBe(1);

    const replay = await withIdempotency({
      store,
      actorId: ALICE_ID,
      endpoint: "POST:/api/devices",
      idempotencyKey: "idem-123",
      payload: { brand: "Apple" },
      execute: async () => {
        execCount += 1;
        return { statusCode: 201, body: { fixspinId: "SHOULD-NOT-RUN" } };
      }
    });
    expect(replay.replayed).toBe(true);
    expect(replay.body.fixspinId).toBe("FS-IN-2345-6789-H");
    expect(execCount).toBe(1);

    await expect(
      withIdempotency({
        store,
        actorId: ALICE_ID,
        endpoint: "POST:/api/devices",
        idempotencyKey: "idem-123",
        payload: { brand: "Different" },
        execute: async () => ({ statusCode: 201, body: {} })
      })
    ).rejects.toThrow(/Idempotency-Key/);
  });
});
