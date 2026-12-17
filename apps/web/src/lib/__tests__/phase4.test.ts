import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Db } from "mongodb";
import { createMemoryMongoDb, seedTestUser } from "@/lib/__tests__/mongo-memory-db";
import { getDevicePassportByFixSpinId, registerDeviceInMongo } from "@/lib/services/device-service";
import { issueAccessCode, lookupDeviceInMongo } from "@/lib/services/access-service";
import { createRepairJobInMongo, transitionRepairJobInMongo } from "@/lib/services/repair-service";
import {
  createShareLinkInMongo,
  handleTransferActionInMongo,
  initiateTransferInMongo,
  resolveShareLinkInMongo
} from "@/lib/services/transfer-service";

const activeDbRef: { db: Db | null } = { db: null };

vi.mock("@/lib/db/mongo", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/db/mongo")>();
  return {
    ...actual,
    getDb: async () => activeDbRef.db!,
    runInMongoTransaction: async <T>(fn: (db: Db) => Promise<T>) => fn(activeDbRef.db!)
  };
});

const SELLER = "11111111-1111-4111-8111-111111111111";
const BUYER = "22222222-2222-4222-8222-222222222222";
const TECH = "33333333-3333-4333-8333-333333333333";

describe("Phase 4 — Ownership Transfer, Grant/Link Revocation & Privacy-Safe Sharing", () => {
  let db: Db;
  let deviceId: string;
  let fixspinId: string;

  beforeEach(async () => {
    process.env.FIXSPIN_ENCRYPTION_KEY =
      "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";
    process.env.FIXSPIN_IDENTIFIER_HMAC_KEY =
      "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
    process.env.FIXSPIN_ENCRYPTION_KEY_VERSION = "v1";

    db = await createMemoryMongoDb("fixspin_phase4");
    activeDbRef.db = db;

    await seedTestUser(db, { id: SELLER, email: "seller@test.in", displayName: "Seller PII" });
    await seedTestUser(db, { id: BUYER, email: "buyer@test.in", displayName: "Buyer" });
    await seedTestUser(db, {
      id: TECH,
      email: "tech@test.in",
      displayName: "Tech",
      role: "technician"
    });

    const reg = await registerDeviceInMongo({
      db,
      actorId: SELLER,
      actorRole: "customer",
      idempotencyKey: null,
      requestId: "req-p4-dev",
      rawInput: {
        category: "laptop",
        brand: "Apple",
        model: "MacBook Air M2",
        identifiers: [{ identifierType: "serial", value: "C02ZZ112ABCD" }]
      }
    });
    deviceId = reg.body.deviceId;
    fixspinId = reg.body.fixspinId;
  });

  it("transfers device atomically, preserves repair history, revokes prior access/share links, and hides seller PII", async () => {
    const code = await issueAccessCode({
      db,
      actorId: SELLER,
      actorRole: "customer",
      requestId: "req-p4-code",
      rawInput: {
        deviceId,
        scope: ["view_passport", "view_repairs", "create_repair"],
        expiresInMinutes: 60
      }
    });
    const lookup = await lookupDeviceInMongo({
      db,
      actorId: TECH,
      requestId: "req-p4-lookup",
      rawInput: { fixspinId, accessCode: code.code, grantTarget: "self" }
    });

    const job = await createRepairJobInMongo({
      db,
      actorId: TECH,
      actorRole: "technician",
      idempotencyKey: null,
      requestId: "req-j",
      rawInput: { deviceId, grantId: lookup.grantId, intakeNotes: "Keyboard key sticky" }
    });
    const jobId = (job.body as { jobId: string }).jobId;

    await transitionRepairJobInMongo({
      db,
      actorId: TECH,
      actorRole: "technician",
      jobId,
      action: "diagnose",
      rawPayload: { diagnosisNotes: "Debris under key" },
      requestId: "req-d"
    });
    await transitionRepairJobInMongo({
      db,
      actorId: TECH,
      actorRole: "technician",
      jobId,
      action: "send_estimate",
      rawPayload: {
        laborAmountPaise: 30000,
        partsAmountPaise: 0,
        lineItems: [{ description: "Cleaning", kind: "labor", amountPaise: 30000 }]
      },
      requestId: "req-e"
    });
    const est = await db
      .collection<{ id: string }>("repair_estimates")
      .findOne({ repairJobId: jobId });
    await transitionRepairJobInMongo({
      db,
      actorId: SELLER,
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
      rawPayload: {
        summary: "Key mechanism cleaned",
        workPerformed: "Cleaned scissor mechanism"
      },
      requestId: "req-c"
    });

    // SELLER creates a share link before transfer
    const share = await createShareLinkInMongo({
      db,
      actorId: SELLER,
      actorRole: "customer",
      requestId: "req-share",
      rawInput: {
        deviceId,
        scope: ["view_passport", "view_repairs"],
        expiresInHours: 24
      }
    });

    const shareView = await resolveShareLinkInMongo({ db, rawToken: share.shareToken });
    expect(shareView.fixspinId).toBe(fixspinId);
    expect(shareView.identifiers[0]!.maskedValue).toContain("ABCD");
    expect(shareView.repairs).toHaveLength(1);
    expect(JSON.stringify(shareView)).not.toContain("Seller PII");

    // Initiate transfer to buyer@test.in
    const transfer = await initiateTransferInMongo({
      db,
      actorId: SELLER,
      actorRole: "customer",
      requestId: "req-t-init",
      rawInput: { deviceId, toEmail: "buyer@test.in", expiryDays: 7 }
    });

    // Second simultaneous pending transfer is blocked by partial unique index
    await expect(
      initiateTransferInMongo({
        db,
        actorId: SELLER,
        actorRole: "customer",
        requestId: "req-t-dup",
        rawInput: { deviceId, toEmail: "another@test.in", expiryDays: 7 }
      })
    ).rejects.toThrow(/already exists/);

    // Wrong email rejected
    await expect(
      handleTransferActionInMongo({
        db,
        actorId: BUYER,
        actorRole: "customer",
        actorEmail: "impostor@test.in",
        transferId: transfer.transferId,
        requestId: "req-t-bad",
        rawInput: { action: "accept", token: transfer.inviteToken }
      })
    ).rejects.toThrow(/another email/);

    // Buyer accepts transfer
    await handleTransferActionInMongo({
      db,
      actorId: BUYER,
      actorRole: "customer",
      actorEmail: "buyer@test.in",
      transferId: transfer.transferId,
      requestId: "req-t-ok",
      rawInput: { action: "accept", token: transfer.inviteToken }
    });

    // 1. Seller loses access and share link is revoked automatically
    await expect(
      getDevicePassportByFixSpinId({
        db,
        actorId: SELLER,
        actorRole: "customer",
        rawFixSpinId: fixspinId,
        requestId: "req-seller-after"
      })
    ).rejects.toThrow("Not found or access not granted.");

    await expect(
      resolveShareLinkInMongo({ db, rawToken: share.shareToken })
    ).rejects.toThrow(/invalid, expired, or revoked/);

    // 2. Technician grant also revoked upon transfer
    await expect(
      getDevicePassportByFixSpinId({
        db,
        actorId: TECH,
        actorRole: "technician",
        rawFixSpinId: fixspinId,
        requestId: "req-tech-after-transfer"
      })
    ).rejects.toThrow("Not found or access not granted.");

    // 3. Buyer owns the device and inherits repair records
    const buyerPassport = await getDevicePassportByFixSpinId({
      db,
      actorId: BUYER,
      actorRole: "customer",
      rawFixSpinId: fixspinId,
      requestId: "req-buyer-after"
    });
    expect(buyerPassport.accessMode).toBe("owner");

    const buyerRepairCount = await db.collection("repair_records").countDocuments({ deviceId });
    expect(buyerRepairCount).toBe(1);
  });
});
