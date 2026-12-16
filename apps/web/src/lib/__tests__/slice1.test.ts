import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { PGlite } from "@electric-sql/pglite";
import { formatFixSpinId, validateFixSpinId } from "@fixspin/shared";
import {
  asAuthenticatedUser,
  bootTestPostgres,
  createTestUser
} from "@/lib/__tests__/pglite-helper";
import { registerDeviceWithRetry, type DeviceTxPort } from "@/lib/services/device-service";
import { withIdempotency, type IdempotencyStore } from "@/lib/services/idempotency";

const ALICE_ID = "11111111-1111-4111-8111-111111111111";
const BOB_ID = "22222222-2222-4222-8222-222222222222";
const ADMIN_ID = "99999999-9999-4999-8999-999999999999";

describe("Slice 1 — Foundation, Auth/Roles, Device Registration & RLS", () => {
  let db: PGlite;

  beforeEach(async () => {
    process.env.FIXSPIN_ENCRYPTION_KEY =
      "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";
    process.env.FIXSPIN_IDENTIFIER_HMAC_KEY =
      "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
    process.env.FIXSPIN_ENCRYPTION_KEY_VERSION = "v1";

    db = await bootTestPostgres(["202612060001_slice1_foundation.sql"]);
    await createTestUser(db, { id: ALICE_ID, email: "alice@test.in", displayName: "Alice" });
    await createTestUser(db, { id: BOB_ID, email: "bob@test.in", displayName: "Bob" });
    await createTestUser(db, {
      id: ADMIN_ID,
      email: "admin@test.in",
      displayName: "Admin",
      role: "platform_admin"
    });
  });

  afterEach(async () => {
    if (db) {
      await db.close();
    }
  });

  function makePgTxPort(): DeviceTxPort {
    return {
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
  }

  it("registers a device atomically with encrypted identifier and isolates it from a second customer", async () => {
    const reg = await registerDeviceWithRetry({
      txPort: makePgTxPort(),
      actorId: ALICE_ID,
      actorRole: "customer",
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

    expect(validateFixSpinId(reg.fixspinId).valid).toBe(true);

    // Alice (owner) can read device & masked last4 metadata
    const aliceDevices = await asAuthenticatedUser(db, ALICE_ID, async (tx) => {
      const r = await tx.query<{ fixspin_id: string }>(
        `SELECT fixspin_id FROM public.devices WHERE id = $1`,
        [reg.deviceId]
      );
      return r.rows;
    });
    expect(aliceDevices).toHaveLength(1);
    expect(aliceDevices[0]!.fixspin_id).toBe(reg.fixspinId);

    const aliceIdentMeta = await asAuthenticatedUser(db, ALICE_ID, async (tx) => {
      const r = await tx.query<{ last4: string; identifier_type: string }>(
        `SELECT identifier_type, last4 FROM public.device_identifiers WHERE device_id = $1`,
        [reg.deviceId]
      );
      return r.rows;
    });
    expect(aliceIdentMeta[0]).toEqual({ identifier_type: "imei", last4: "0123" });

    // Authenticated client cannot select raw ciphertext column
    await expect(
      asAuthenticatedUser(db, ALICE_ID, async (tx) => {
        return tx.query(`SELECT ciphertext FROM public.device_identifiers`);
      })
    ).rejects.toThrow(/permission denied/i);

    // Bob (second customer) sees zero rows across devices, identifiers, and ownerships
    const bobDevices = await asAuthenticatedUser(db, BOB_ID, async (tx) => {
      return (await tx.query(`SELECT id FROM public.devices`)).rows;
    });
    expect(bobDevices).toHaveLength(0);

    const bobIdents = await asAuthenticatedUser(db, BOB_ID, async (tx) => {
      return (await tx.query(`SELECT id, last4 FROM public.device_identifiers`)).rows;
    });
    expect(bobIdents).toHaveLength(0);

    const bobOwn = await asAuthenticatedUser(db, BOB_ID, async (tx) => {
      return (await tx.query(`SELECT id FROM public.device_ownerships`)).rows;
    });
    expect(bobOwn).toHaveLength(0);

    // Bob cannot update Alice's device
    const bobUpdate = await asAuthenticatedUser(db, BOB_ID, async (tx) => {
      return tx.query(`UPDATE public.devices SET brand = 'Hacked' WHERE id = $1 RETURNING id`, [
        reg.deviceId
      ]);
    });
    expect(bobUpdate.rows).toHaveLength(0);
  });

  it("retries FixSpin ID generation on collision and remains collision-safe under concurrent calls", async () => {
    const fixedFirst = formatFixSpinId("IN", "23456789");
    const fixedSecond = formatFixSpinId("IN", "3456789A");
    await registerDeviceWithRetry({
      txPort: makePgTxPort(),
      actorId: ALICE_ID,
      actorRole: "customer",
      requestId: "req-seed",
      idGenerator: () => fixedFirst,
      rawInput: { category: "laptop", brand: "Lenovo", model: "ThinkPad X1" }
    });

    // Second call simulates a collision on attempt 1, then succeeds on attempt 2
    let calls = 0;
    const second = await registerDeviceWithRetry({
      txPort: makePgTxPort(),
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

    // Concurrent batch of 15 registrations all succeed with distinct FixSpin IDs
    const batch = await Promise.all(
      Array.from({ length: 15 }, (_, idx) =>
        registerDeviceWithRetry({
          txPort: makePgTxPort(),
          actorId: idx % 2 === 0 ? ALICE_ID : BOB_ID,
          actorRole: "customer",
          requestId: `req-concurrent-${idx}`,
          rawInput: { category: "smartphone", brand: "Brand", model: `Model ${idx}` }
        })
      )
    );
    const uniqueIds = new Set(batch.map((b) => b.fixspinId));
    expect(uniqueIds.size).toBe(15);
  });

  it("blocks self-role escalation, duplicate active ownership, and audit log tampering", async () => {
    await expect(
      asAuthenticatedUser(db, ALICE_ID, async (tx) => {
        return tx.query(`UPDATE public.profiles SET role = 'platform_admin' WHERE id = $1`, [
          ALICE_ID
        ]);
      })
    ).rejects.toThrow(/FORBIDDEN/);

    // Non-customer roles cannot register devices via registerDeviceWithRetry
    await expect(
      registerDeviceWithRetry({
        txPort: makePgTxPort(),
        actorId: ADMIN_ID,
        actorRole: "platform_admin",
        requestId: "req-bad-role",
        rawInput: { category: "smartphone", brand: "Test", model: "X" }
      })
    ).rejects.toThrow(/Only customer accounts/);

    const reg = await registerDeviceWithRetry({
      txPort: makePgTxPort(),
      actorId: ALICE_ID,
      actorRole: "customer",
      requestId: "req-own",
      rawInput: { category: "tablet", brand: "Samsung", model: "Tab S9" }
    });

    // Partial unique index enforces 1 active owner per device
    await expect(
      db.query(
        `INSERT INTO public.device_ownerships (device_id, owner_id, acquisition_type) VALUES ($1, $2, 'manual_registration')`,
        [reg.deviceId, BOB_ID]
      )
    ).rejects.toThrow();

    // Audit log cannot be updated or deleted
    await expect(db.query(`DELETE FROM public.audit_logs`)).rejects.toThrow(/IMMUTABLE_RECORD/);
    await expect(
      db.query(`UPDATE public.audit_logs SET action = 'tampered'`)
    ).rejects.toThrow(/IMMUTABLE_RECORD/);
  });

  it("enforces Idempotency-Key replay and rejects mismatched payload reuse", async () => {
    const map = new Map<string, { requestHash: string; statusCode: number; responseBody: Record<string, unknown> }>();
    const store: IdempotencyStore = {
      async get(a, e, k) {
        return map.get(`${a}:${e}:${k}`) ?? null;
      },
      async save(a, e, k, r) {
        map.set(`${a}:${e}:${k}`, r);
      }
    };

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
