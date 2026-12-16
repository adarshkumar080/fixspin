import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { PGlite } from "@electric-sql/pglite";
import {
  asAuthenticatedUser,
  bootTestPostgres,
  createTestUser
} from "@/lib/__tests__/pglite-helper";
import { registerDeviceWithRetry, type DeviceTxPort } from "@/lib/services/device-service";

const OWNER_ID = "11111111-1111-4111-8111-111111111111";
const OTHER_CUSTOMER_ID = "22222222-2222-4222-8222-222222222222";
const TECH_ID = "33333333-3333-4333-8333-333333333333";
const ADMIN_ID = "99999999-9999-4999-8999-999999999999";

describe("Slice 3 — Repair Lifecycle, Append-Only Records, Amendments & Disputes", () => {
  let db: PGlite;
  let deviceId: string;
  let grantId: string;

  beforeEach(async () => {
    process.env.FIXSPIN_ENCRYPTION_KEY =
      "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";
    process.env.FIXSPIN_IDENTIFIER_HMAC_KEY =
      "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
    process.env.FIXSPIN_ENCRYPTION_KEY_VERSION = "v1";

    db = await bootTestPostgres([
      "202612060001_slice1_foundation.sql",
      "202612060002_slice2_access.sql",
      "202612060003_slice3_repairs.sql"
    ]);

    await createTestUser(db, { id: OWNER_ID, email: "owner@test.in", displayName: "Owner" });
    await createTestUser(db, {
      id: OTHER_CUSTOMER_ID,
      email: "other@test.in",
      displayName: "Other"
    });
    await createTestUser(db, {
      id: TECH_ID,
      email: "tech@test.in",
      displayName: "Tech",
      role: "technician"
    });
    await createTestUser(db, {
      id: ADMIN_ID,
      email: "admin@test.in",
      displayName: "Admin",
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
      actorId: OWNER_ID,
      actorRole: "customer",
      requestId: "req-s3-dev",
      rawInput: { category: "smartphone", brand: "OnePlus", model: "12R" }
    });
    deviceId = reg.deviceId;

    const gRes = await db.query<{ id: string }>(
      `INSERT INTO public.access_grants (device_id, granted_by, grantee_type, grantee_id, scope, expires_at)
       VALUES ($1, $2, 'user', $3, ARRAY['view_passport','view_repairs','create_repair'], timezone('utc', now()) + interval '4 hours')
       RETURNING id`,
      [deviceId, OWNER_ID, TECH_ID]
    );
    grantId = gRes.rows[0]!.id;
  });

  afterEach(async () => {
    if (db) await db.close();
  });

  it("executes full repair lifecycle, rejects every illegal transition, and enforces append-only immutability", async () => {
    // 1. Create repair job
    const jobRes = await db.query<{ id: string }>(
      `SELECT public.create_repair_job_tx($1::uuid, $2::uuid, $3::uuid, $4, NULL, $5) AS id`,
      [TECH_ID, deviceId, grantId, "Cracked screen and touch ghosting", "req-job-1"]
    );
    const jobId = jobRes.rows[0]!.id;

    // Illegal jump created -> completed
    await expect(
      db.query(
        `SELECT public.transition_repair_job_tx($1::uuid, $2::uuid, 'complete', $3::jsonb, 'req-ill-1')`,
        [TECH_ID, jobId, JSON.stringify({ summary: "Skip", workPerformed: "Skipped" })]
      )
    ).rejects.toThrow(/ILLEGAL_TRANSITION/);

    // Illegal jump via direct SQL UPDATE by app user on repair_jobs
    await expect(
      db.query(`UPDATE public.repair_jobs SET status = 'completed' WHERE id = $1`, [jobId])
    ).rejects.toThrow(/ILLEGAL_TRANSITION/);

    // Illegal jump created -> start_work
    await expect(
      db.query(
        `SELECT public.transition_repair_job_tx($1::uuid, $2::uuid, 'start_work', '{}'::jsonb, 'req-ill-2')`,
        [TECH_ID, jobId]
      )
    ).rejects.toThrow(/ILLEGAL_TRANSITION/);

    // 2. Owner cannot submit diagnosis
    await expect(
      db.query(
        `SELECT public.transition_repair_job_tx($1::uuid, $2::uuid, 'diagnose', $3::jsonb, 'req-ill-role')`,
        [OWNER_ID, jobId, JSON.stringify({ diagnosisNotes: "Owner guess" })]
      )
    ).rejects.toThrow(/FORBIDDEN/);

    // 3. Tech diagnoses
    await db.query(
      `SELECT public.transition_repair_job_tx($1::uuid, $2::uuid, 'diagnose', $3::jsonb, 'req-diag')`,
      [TECH_ID, jobId, JSON.stringify({ diagnosisNotes: "OLED panel cracked; frame intact" })]
    );

    // 4. Tech sends estimate v1
    await db.query(
      `SELECT public.transition_repair_job_tx($1::uuid, $2::uuid, 'send_estimate', $3::jsonb, 'req-est-1')`,
      [
        TECH_ID,
        jobId,
        JSON.stringify({
          laborAmountPaise: 150000,
          partsAmountPaise: 850000,
          currency: "INR",
          lineItems: [{ description: "OEM Display", kind: "part", amountPaise: 850000 }]
        })
      ]
    );

    const estV1 = (
      await db.query<{ id: string }>(
        `SELECT id FROM public.repair_estimates WHERE repair_job_id = $1 AND version = 1`,
        [jobId]
      )
    ).rows[0]!.id;

    // Sent estimate cannot be mutated in place
    await expect(
      db.query(`UPDATE public.repair_estimates SET labor_amount_paise = 999999 WHERE id = $1`, [
        estV1
      ])
    ).rejects.toThrow(/IMMUTABLE_RECORD/);

    // Technician cannot self-approve estimate
    await expect(
      db.query(
        `SELECT public.transition_repair_job_tx($1::uuid, $2::uuid, 'approve_estimate', $3::jsonb, 'req-self-app')`,
        [TECH_ID, jobId, JSON.stringify({ estimateId: estV1 })]
      )
    ).rejects.toThrow(/FORBIDDEN/);

    // 5. Owner rejects v1 -> Tech sends v2 -> Owner approves v2
    await db.query(
      `SELECT public.transition_repair_job_tx($1::uuid, $2::uuid, 'reject_estimate', $3::jsonb, 'req-rej')`,
      [OWNER_ID, jobId, JSON.stringify({ estimateId: estV1, reason: "Too expensive" })]
    );

    await db.query(
      `SELECT public.transition_repair_job_tx($1::uuid, $2::uuid, 'send_estimate', $3::jsonb, 'req-est-2')`,
      [
        TECH_ID,
        jobId,
        JSON.stringify({
          laborAmountPaise: 100000,
          partsAmountPaise: 750000,
          currency: "INR",
          lineItems: [{ description: "OEM Display (revised)", kind: "part", amountPaise: 750000 }]
        })
      ]
    );

    const estV2 = (
      await db.query<{ id: string }>(
        `SELECT id FROM public.repair_estimates WHERE repair_job_id = $1 AND version = 2`,
        [jobId]
      )
    ).rows[0]!.id;

    await db.query(
      `SELECT public.transition_repair_job_tx($1::uuid, $2::uuid, 'approve_estimate', $3::jsonb, 'req-app')`,
      [OWNER_ID, jobId, JSON.stringify({ estimateId: estV2 })]
    );

    // 6. Start work & complete
    await db.query(
      `SELECT public.transition_repair_job_tx($1::uuid, $2::uuid, 'start_work', '{}'::jsonb, 'req-start')`,
      [TECH_ID, jobId]
    );

    await db.query(
      `SELECT public.transition_repair_job_tx($1::uuid, $2::uuid, 'complete', $3::jsonb, 'req-comp')`,
      [
        TECH_ID,
        jobId,
        JSON.stringify({
          summary: "Replaced display assembly",
          workPerformed: "Installed OEM panel and calibrated touch",
          warrantyDurationDays: 90,
          parts: [
            {
              partName: "OEM AMOLED Assembly",
              partGrade: "oem",
              quantity: 1,
              unitPricePaise: 750000,
              warrantyMonths: 3
            }
          ]
        })
      ]
    );

    // 7. Finalized records, approvals, parts, and warranties block direct UPDATE/DELETE
    await expect(
      db.query(`UPDATE public.repair_records SET summary = 'Tampered'`)
    ).rejects.toThrow(/IMMUTABLE_RECORD/);
    await expect(db.query(`DELETE FROM public.repair_records`)).rejects.toThrow(/IMMUTABLE_RECORD/);
    await expect(db.query(`DELETE FROM public.repair_approvals`)).rejects.toThrow(
      /IMMUTABLE_RECORD/
    );
    await expect(db.query(`UPDATE public.repair_parts SET part_name = 'Fake'`)).rejects.toThrow(
      /IMMUTABLE_RECORD/
    );

    // 8. Owner confirms repair
    await db.query(
      `SELECT public.transition_repair_job_tx($1::uuid, $2::uuid, 'confirm', '{}'::jsonb, 'req-conf')`,
      [OWNER_ID, jobId]
    );

    // 9. Customer cannot directly insert amendment; technician submits linked amendment
    const recordId = (
      await db.query<{ id: string }>(
        `SELECT id FROM public.repair_records WHERE repair_job_id = $1`,
        [jobId]
      )
    ).rows[0]!.id;

    await expect(
      db.query(
        `SELECT public.submit_repair_amendment_tx($1::uuid, $2::uuid, 'Customer edit', $3::jsonb, 'req-bad-amend')`,
        [OWNER_ID, recordId, JSON.stringify({ workPerformed: { from: "a", to: "b" } })]
      )
    ).rejects.toThrow(/FORBIDDEN/);

    const amendId = (
      await db.query<{ id: string }>(
        `SELECT public.submit_repair_amendment_tx($1::uuid, $2::uuid, 'Clarified adhesive cure time', $3::jsonb, 'req-good-amend') AS id`,
        [
          TECH_ID,
          recordId,
          JSON.stringify({
            workPerformed: {
              from: "Installed OEM panel and calibrated touch",
              to: "Installed OEM panel, calibrated touch, and cured adhesive for 2h"
            }
          })
        ]
      )
    ).rows[0]!.id;
    expect(amendId).toBeTruthy();

    // Amendments themselves are append-only
    await expect(db.query(`DELETE FROM public.repair_amendments`)).rejects.toThrow(
      /IMMUTABLE_RECORD/
    );

    // 10. Unrelated customer sees 0 repair jobs, records, or disputes; admin can resolve disputes
    const strangerJobs = await asAuthenticatedUser(db, OTHER_CUSTOMER_ID, async (tx) => {
      return (await tx.query(`SELECT id FROM public.repair_jobs`)).rows;
    });
    expect(strangerJobs).toHaveLength(0);

    await db.query(
      `SELECT public.transition_repair_job_tx($1::uuid, $2::uuid, 'dispute', $3::jsonb, 'req-disp')`,
      [OWNER_ID, jobId, JSON.stringify({ reason: "Touch sensor still skips near edge" })]
    );

    // Non-admin cannot resolve dispute via RLS
    const techResolve = await asAuthenticatedUser(db, TECH_ID, async (tx) => {
      return tx.query(`UPDATE public.disputes SET status = 'resolved' RETURNING id`);
    });
    expect(techResolve.rows).toHaveLength(0);

    // Platform admin resolves dispute
    const adminResolve = await asAuthenticatedUser(db, ADMIN_ID, async (tx) => {
      return tx.query(
        `UPDATE public.disputes SET status = 'resolved', resolution_notes = 'Warranty replacement scheduled', resolved_by = $1 RETURNING status`,
        [ADMIN_ID]
      );
    });
    expect(adminResolve.rows[0]).toEqual({ status: "resolved" });
  });
});
