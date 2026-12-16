import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { PGlite } from "@electric-sql/pglite";
import {
  asAuthenticatedUser,
  bootTestPostgres,
  createTestUser
} from "@/lib/__tests__/pglite-helper";
import { registerDeviceWithRetry, type DeviceTxPort } from "@/lib/services/device-service";

const CUST_A = "11111111-1111-4111-8111-111111111111";
const CUST_B = "22222222-2222-4222-8222-222222222222";
const TECH = "33333333-3333-4333-8333-333333333333";
const SHOP_ADMIN = "44444444-4444-4444-8444-444444444444";
const PLATFORM_ADMIN = "99999999-9999-4999-8999-999999999999";

describe("Phase 2 — Cross-Role Denial Matrix, DB Rate Limit & Account Anonymization", () => {
  let db: PGlite;
  let deviceId: string;

  beforeEach(async () => {
    process.env.FIXSPIN_ENCRYPTION_KEY =
      "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";
    process.env.FIXSPIN_IDENTIFIER_HMAC_KEY =
      "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
    process.env.FIXSPIN_ENCRYPTION_KEY_VERSION = "v1";

    db = await bootTestPostgres([
      "202612060001_slice1_foundation.sql",
      "202612060002_slice2_access.sql",
      "202612060003_slice3_repairs.sql",
      "202612060004_phase2_hardening.sql"
    ]);

    await createTestUser(db, { id: CUST_A, email: "a@test.in", displayName: "Customer A" });
    await createTestUser(db, { id: CUST_B, email: "b@test.in", displayName: "Customer B" });
    await createTestUser(db, {
      id: TECH,
      email: "tech@test.in",
      displayName: "Tech",
      role: "technician"
    });
    await createTestUser(db, {
      id: SHOP_ADMIN,
      email: "shop@test.in",
      displayName: "ShopAdmin",
      role: "shop_admin"
    });
    await createTestUser(db, {
      id: PLATFORM_ADMIN,
      email: "admin@test.in",
      displayName: "PlatformAdmin",
      role: "platform_admin"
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
      actorId: CUST_A,
      actorRole: "customer",
      requestId: "req-p2-dev",
      rawInput: { category: "smartphone", brand: "Pixel", model: "8a" }
    });
    deviceId = reg.deviceId;
  });

  afterEach(async () => {
    if (db) await db.close();
  });

  it("enforces cross-role and cross-account denial across all non-owner accounts", async () => {
    for (const actorId of [CUST_B, TECH, SHOP_ADMIN]) {
      const devices = await asAuthenticatedUser(db, actorId, async (tx) => {
        return (await tx.query(`SELECT id FROM public.devices`)).rows;
      });
      expect(devices).toHaveLength(0);

      const codes = await asAuthenticatedUser(db, actorId, async (tx) => {
        return (await tx.query(`SELECT id FROM public.access_codes`)).rows;
      });
      expect(codes).toHaveLength(0);

      const rateRows = await asAuthenticatedUser(db, actorId, async (tx) => {
        return (await tx.query(`SELECT bucket_key FROM public.rate_limits`)).rows;
      });
      expect(rateRows).toHaveLength(0);
    }

    // Platform admin CAN audit-read devices, but cannot mutate another customer's device descriptive fields
    const adminDevices = await asAuthenticatedUser(db, PLATFORM_ADMIN, async (tx) => {
      return (await tx.query(`SELECT id FROM public.devices`)).rows;
    });
    expect(adminDevices).toHaveLength(1);

    const adminUpdate = await asAuthenticatedUser(db, PLATFORM_ADMIN, async (tx) => {
      return (
        await tx.query(`UPDATE public.devices SET brand = 'Hijacked' WHERE id = $1 RETURNING id`, [
          deviceId
        ])
      ).rows;
    });
    expect(adminUpdate).toHaveLength(0);
  });

  it("enforces DB-backed rate limiting and account anonymization preserving repair records", async () => {
    const r1 = await db.query<{ res: { allowed: boolean; remaining: number } }>(
      `SELECT public.check_rate_limit_db('p2:bucket', 2, 60) AS res`
    );
    expect(r1.rows[0]!.res.allowed).toBe(true);
    expect(r1.rows[0]!.res.remaining).toBe(1);

    const r2 = await db.query<{ res: { allowed: boolean } }>(
      `SELECT public.check_rate_limit_db('p2:bucket', 2, 60) AS res`
    );
    expect(r2.rows[0]!.res.allowed).toBe(true);

    const r3 = await db.query<{ res: { allowed: boolean } }>(
      `SELECT public.check_rate_limit_db('p2:bucket', 2, 60) AS res`
    );
    expect(r3.rows[0]!.res.allowed).toBe(false);

    // Create completed repair record before CUST_A deletes account
    const gRes = await db.query<{ id: string }>(
      `INSERT INTO public.access_grants (device_id, granted_by, grantee_type, grantee_id, scope, expires_at)
       VALUES ($1, $2, 'user', $3, ARRAY['view_passport','view_repairs','create_repair'], timezone('utc', now()) + interval '2 hours')
       RETURNING id`,
      [deviceId, CUST_A, TECH]
    );
    const jobRes = await db.query<{ id: string }>(
      `SELECT public.create_repair_job_tx($1::uuid, $2::uuid, $3::uuid, 'Battery swap', NULL, 'req-j') AS id`,
      [TECH, deviceId, gRes.rows[0]!.id]
    );
    const jobId = jobRes.rows[0]!.id;
    await db.query(
      `SELECT public.transition_repair_job_tx($1::uuid, $2::uuid, 'diagnose', '{"diagnosisNotes":"Battery degraded"}'::jsonb, 'req-d')`,
      [TECH, jobId]
    );
    await db.query(
      `SELECT public.transition_repair_job_tx($1::uuid, $2::uuid, 'send_estimate', '{"laborAmountPaise":50000,"partsAmountPaise":200000,"lineItems":[{"description":"Battery","kind":"part","amountPaise":200000}]}'::jsonb, 'req-e')`,
      [TECH, jobId]
    );
    const estId = (
      await db.query<{ id: string }>(`SELECT id FROM public.repair_estimates WHERE repair_job_id = $1`, [
        jobId
      ])
    ).rows[0]!.id;
    await db.query(
      `SELECT public.transition_repair_job_tx($1::uuid, $2::uuid, 'approve_estimate', $3::jsonb, 'req-a')`,
      [CUST_A, jobId, JSON.stringify({ estimateId: estId })]
    );
    await db.query(
      `SELECT public.transition_repair_job_tx($1::uuid, $2::uuid, 'start_work', '{}'::jsonb, 'req-s')`,
      [TECH, jobId]
    );
    await db.query(
      `SELECT public.transition_repair_job_tx($1::uuid, $2::uuid, 'complete', '{"summary":"Battery replaced","workPerformed":"Installed new battery"}'::jsonb, 'req-c')`,
      [TECH, jobId]
    );

    // Anonymize CUST_A
    const anonRes = await db.query<{ res: { anonymized: boolean } }>(
      `SELECT public.anonymize_account_tx($1::uuid, 'req-anon') AS res`,
      [CUST_A]
    );
    expect(anonRes.rows[0]!.res.anonymized).toBe(true);

    const prof = (
      await db.query<{ display_name: string; is_anonymized: boolean }>(
        `SELECT display_name, is_anonymized FROM public.profiles WHERE id = $1`,
        [CUST_A]
      )
    ).rows[0]!;
    expect(prof.display_name).toBe("Deleted user");
    expect(prof.is_anonymized).toBe(true);

    // Grant issued by CUST_A was automatically revoked and repair record remains intact
    const activeGrants = (
      await db.query<{ count: string }>(
        `SELECT count(*) FROM public.access_grants WHERE granted_by = $1 AND revoked_at IS NULL`,
        [CUST_A]
      )
    ).rows[0]!.count;
    expect(Number(activeGrants)).toBe(0);

    const repairRecordsCount = (
      await db.query<{ count: string }>(
        `SELECT count(*) FROM public.repair_records WHERE device_id = $1`,
        [deviceId]
      )
    ).rows[0]!.count;
    expect(Number(repairRecordsCount)).toBe(1);
  });
});
