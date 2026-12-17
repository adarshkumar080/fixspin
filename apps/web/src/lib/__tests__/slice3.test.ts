import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Db } from "mongodb";
import { createMemoryMongoDb, seedTestUser } from "@/lib/__tests__/mongo-memory-db";
import { registerDeviceInMongo } from "@/lib/services/device-service";
import { issueAccessCode, lookupDeviceInMongo } from "@/lib/services/access-service";
import {
  createRepairJobInMongo,
  openDisputeInMongo,
  resolveDisputeInMongo,
  submitAmendmentInMongo,
  transitionRepairJobInMongo
} from "@/lib/services/repair-service";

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
const OTHER_CUSTOMER_ID = "22222222-2222-4222-8222-222222222222";
const TECH_ID = "33333333-3333-4333-8333-333333333333";
const ADMIN_ID = "99999999-9999-4999-8999-999999999999";

describe("Slice 3 — Repair Lifecycle, Append-Only Records, Amendments & Disputes", () => {
  let db: Db;
  let deviceId: string;
  let fixspinId: string;
  let grantId: string;

  beforeEach(async () => {
    process.env.FIXSPIN_ENCRYPTION_KEY =
      "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";
    process.env.FIXSPIN_IDENTIFIER_HMAC_KEY =
      "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
    process.env.FIXSPIN_ENCRYPTION_KEY_VERSION = "v1";

    db = await createMemoryMongoDb("fixspin_slice3");
    activeDbRef.db = db;

    await seedTestUser(db, { id: OWNER_ID, email: "owner@test.in", displayName: "Owner" });
    await seedTestUser(db, {
      id: OTHER_CUSTOMER_ID,
      email: "other@test.in",
      displayName: "Other"
    });
    await seedTestUser(db, {
      id: TECH_ID,
      email: "tech@test.in",
      displayName: "Tech",
      role: "technician"
    });
    await seedTestUser(db, {
      id: ADMIN_ID,
      email: "admin@test.in",
      displayName: "Admin",
      role: "platform_admin"
    });

    const reg = await registerDeviceInMongo({
      db,
      actorId: OWNER_ID,
      actorRole: "customer",
      idempotencyKey: null,
      requestId: "req-s3-dev",
      rawInput: { category: "smartphone", brand: "OnePlus", model: "12R" }
    });
    deviceId = reg.body.deviceId;
    fixspinId = reg.body.fixspinId;

    const code = await issueAccessCode({
      db,
      actorId: OWNER_ID,
      actorRole: "customer",
      requestId: "req-s3-code",
      rawInput: {
        deviceId,
        scope: ["view_passport", "view_repairs", "create_repair"],
        expiresInMinutes: 240
      }
    });
    const lookup = await lookupDeviceInMongo({
      db,
      actorId: TECH_ID,
      requestId: "req-s3-lookup",
      rawInput: { fixspinId, accessCode: code.code, grantTarget: "self" }
    });
    grantId = lookup.grantId;
  });

  it("executes full repair lifecycle, rejects illegal transitions, and records amendments + disputes", async () => {
    const created = await createRepairJobInMongo({
      db,
      actorId: TECH_ID,
      actorRole: "technician",
      idempotencyKey: "idem-job-1",
      requestId: "req-job-1",
      rawInput: {
        deviceId,
        grantId,
        intakeNotes: "Cracked screen and touch ghosting"
      }
    });
    const jobId = (created.body as { jobId: string }).jobId;

    // Cannot jump straight from intake_created to complete
    await expect(
      transitionRepairJobInMongo({
        db,
        actorId: TECH_ID,
        actorRole: "technician",
        jobId,
        action: "complete",
        rawPayload: { summary: "Done", workPerformed: "Screen swapped" },
        requestId: "req-illegal-complete"
      })
    ).rejects.toThrow();

    await transitionRepairJobInMongo({
      db,
      actorId: TECH_ID,
      actorRole: "technician",
      jobId,
      action: "diagnose",
      rawPayload: { diagnosisNotes: "OLED panel fractured" },
      requestId: "req-diag"
    });

    await transitionRepairJobInMongo({
      db,
      actorId: TECH_ID,
      actorRole: "technician",
      jobId,
      action: "send_estimate",
      rawPayload: {
        laborAmountPaise: 150000,
        partsAmountPaise: 950000,
        lineItems: [
          { description: "OEM AMOLED Assembly", kind: "part", amountPaise: 950000 },
          { description: "Installation & sealing", kind: "labor", amountPaise: 150000 }
        ]
      },
      requestId: "req-est"
    });

    const est = await db
      .collection<{ id: string; totalAmountPaise: number }>("repair_estimates")
      .findOne({ repairJobId: jobId });
    expect(est?.totalAmountPaise).toBe(1100000);

    // Unrelated customer CANNOT approve estimate
    await expect(
      transitionRepairJobInMongo({
        db,
        actorId: OTHER_CUSTOMER_ID,
        actorRole: "customer",
        jobId,
        action: "approve_estimate",
        rawPayload: { estimateId: est!.id },
        requestId: "req-other-approve"
      })
    ).rejects.toThrow(/Not authorized to modify this repair job/);

    // Owner approves estimate
    await transitionRepairJobInMongo({
      db,
      actorId: OWNER_ID,
      actorRole: "customer",
      jobId,
      action: "approve_estimate",
      rawPayload: { estimateId: est!.id },
      requestId: "req-owner-approve"
    });

    await transitionRepairJobInMongo({
      db,
      actorId: TECH_ID,
      actorRole: "technician",
      jobId,
      action: "start_work",
      rawPayload: {},
      requestId: "req-start"
    });

    await transitionRepairJobInMongo({
      db,
      actorId: TECH_ID,
      actorRole: "technician",
      jobId,
      action: "complete",
      rawPayload: {
        summary: "AMOLED display replaced & calibrated",
        workPerformed: "Installed OEM display, re-applied adhesive, verified touch",
        parts: [
          {
            partName: "OEM AMOLED Panel",
            partGrade: "oem",
            quantity: 1,
            unitPricePaise: 950000,
            warrantyMonths: 6
          }
        ],
        warrantySummary: "Covers touch and display defects",
        warrantyDurationDays: 180
      },
      requestId: "req-complete"
    });

    const rec = await db
      .collection<{ id: string; totalAmountPaise: number; summary: string }>("repair_records")
      .findOne({ repairJobId: jobId });
    expect(rec?.summary).toBe("AMOLED display replaced & calibrated");
    expect(rec?.totalAmountPaise).toBe(1100000);

    // Append-only amendment preserves original record and adds linked amendment
    const amendRes = await submitAmendmentInMongo({
      db,
      actorId: TECH_ID,
      actorRole: "technician",
      requestId: "req-amend",
      rawInput: {
        repairRecordId: rec!.id,
        reason: "Add genuine adhesive gasket note",
        fieldDiff: {
          adhesive: { from: "Standard gasket", to: "OEM waterproof seal" }
        }
      }
    });
    expect(amendRes.amendmentId).toBeTruthy();

    const amendmentsCount = await db
      .collection("repair_amendments")
      .countDocuments({ amendsRecordId: rec!.id });
    expect(amendmentsCount).toBe(1);

    // Owner opens a dispute & platform_admin resolves it
    const dispute = await openDisputeInMongo({
      db,
      actorId: OWNER_ID,
      actorRole: "customer",
      requestId: "req-dispute",
      rawInput: {
        deviceId,
        repairJobId: jobId,
        reason: "Frame alignment gap observed after repair"
      }
    });

    await expect(
      resolveDisputeInMongo({
        db,
        actorId: OWNER_ID,
        actorRole: "customer",
        disputeId: dispute.disputeId,
        requestId: "req-non-admin-resolve",
        rawInput: { status: "dismissed", resolutionNotes: "Self close attempt" }
      })
    ).rejects.toThrow(/Only platform administrators/);

    await resolveDisputeInMongo({
      db,
      actorId: ADMIN_ID,
      actorRole: "platform_admin",
      disputeId: dispute.disputeId,
      requestId: "req-admin-resolve",
      rawInput: {
        status: "resolved",
        resolutionNotes: "Shop agreed to re-seat bezel under warranty"
      }
    });

    const disputeDoc = await db
      .collection<{ status: string }>("disputes")
      .findOne({ id: dispute.disputeId });
    expect(disputeDoc?.status).toBe("resolved");
  });
});
