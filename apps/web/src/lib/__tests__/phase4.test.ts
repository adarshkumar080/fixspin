import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { PGlite } from "@electric-sql/pglite";
import {
  generateOpaqueToken,
  hashOpaqueToken,
  hashRecipientEmail
} from "@fixspin/shared/crypto";
import {
  asAuthenticatedUser,
  bootTestPostgres,
  createTestUser
} from "@/lib/__tests__/pglite-helper";
import { registerDeviceWithRetry, type DeviceTxPort } from "@/lib/services/device-service";

const SELLER = "11111111-1111-4111-8111-111111111111";
const BUYER = "22222222-2222-4222-8222-222222222222";
const TECH = "33333333-3333-4333-8333-333333333333";

describe("Phase 4 — Ownership Transfers & Scoped Share Links", () => {
  let db: PGlite;
  let deviceId: string;
  let fixspinId: string;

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
      "202612060004_phase2_hardening.sql",
      "202612060005_phase4_transfers_sharing.sql"
    ]);

    await createTestUser(db, { id: SELLER, email: "seller@test.in", displayName: "Seller PII" });
    await createTestUser(db, { id: BUYER, email: "buyer@test.in", displayName: "Buyer Name" });
    await createTestUser(db, {
      id: TECH,
      email: "tech@test.in",
      displayName: "Tech",
      role: "technician"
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
      actorId: SELLER,
      actorRole: "customer",
      requestId: "req-p4-dev",
      rawInput: {
        category: "laptop",
        brand: "Apple",
        model: "MacBook Air M3",
        identifiers: [{ identifierType: "serial", value: "C02ZZ999ABCD" }]
      }
    });
    deviceId = reg.deviceId;
    fixspinId = reg.fixspinId;
  });

  afterEach(async () => {
    if (db) await db.close();
  });

  it("completes transfer, revokes prior grants/share links, hides prior owner PII, and carries repair history", async () => {
    const hmacKey = process.env.FIXSPIN_IDENTIFIER_HMAC_KEY!;

    // Create a completed repair under SELLER
    const gRes = await db.query<{ id: string }>(
      `INSERT INTO public.access_grants (device_id, granted_by, grantee_type, grantee_id, scope, expires_at)
       VALUES ($1, $2, 'user', $3, ARRAY['view_passport','view_repairs','create_repair'], timezone('utc', now()) + interval '4 hours')
       RETURNING id`,
      [deviceId, SELLER, TECH]
    );
    const jobId = (
      await db.query<{ id: string }>(
        `SELECT public.create_repair_job_tx($1::uuid, $2::uuid, $3::uuid, 'Keyboard key sticky', NULL, 'req-j') AS id`,
        [TECH, deviceId, gRes.rows[0]!.id]
      )
    ).rows[0]!.id;
    await db.query(
      `SELECT public.transition_repair_job_tx($1::uuid, $2::uuid, 'diagnose', '{"diagnosisNotes":"Debris under key"}'::jsonb, 'req-d')`,
      [TECH, jobId]
    );
    await db.query(
      `SELECT public.transition_repair_job_tx($1::uuid, $2::uuid, 'send_estimate', '{"laborAmountPaise":30000,"partsAmountPaise":0,"lineItems":[{"description":"Cleaning","kind":"labor","amountPaise":30000}]}'::jsonb, 'req-e')`,
      [TECH, jobId]
    );
    const estId = (
      await db.query<{ id: string }>(`SELECT id FROM public.repair_estimates WHERE repair_job_id = $1`, [
        jobId
      ])
    ).rows[0]!.id;
    await db.query(
      `SELECT public.transition_repair_job_tx($1::uuid, $2::uuid, 'approve_estimate', $3::jsonb, 'req-a')`,
      [SELLER, jobId, JSON.stringify({ estimateId: estId })]
    );
    await db.query(
      `SELECT public.transition_repair_job_tx($1::uuid, $2::uuid, 'start_work', '{}'::jsonb, 'req-s')`,
      [TECH, jobId]
    );
    await db.query(
      `SELECT public.transition_repair_job_tx($1::uuid, $2::uuid, 'complete', '{"summary":"Key mechanism cleaned","workPerformed":"Cleaned scissor mechanism"}'::jsonb, 'req-c')`,
      [TECH, jobId]
    );

    // SELLER also creates a share link before transfer
    const shareToken = generateOpaqueToken();
    const shareHash = hashOpaqueToken(shareToken, hmacKey);
    await asAuthenticatedUser(db, SELLER, async (tx) => {
      await tx.query(
        `INSERT INTO public.share_links (device_id, created_by, token_hash, scope, expires_at)
         VALUES ($1, $2, $3, ARRAY['view_passport','view_repairs'], timezone('utc', now()) + interval '24 hours')`,
        [deviceId, SELLER, shareHash]
      );
    });

    // Share link resolves with masked identifiers and zero owner PII
    const shareView = (
      await db.query<{ res: { fixspinId: string; identifiers: Array<{ last4: string }>; repairs: unknown[] } }>(
        `SELECT public.resolve_share_link_tx($1) AS res`,
        [shareHash]
      )
    ).rows[0]!.res;
    expect(shareView.fixspinId).toBe(fixspinId);
    expect(shareView.identifiers[0]!.last4).toBe("ABCD");
    expect(shareView.repairs).toHaveLength(1);
    expect(JSON.stringify(shareView)).not.toContain("Seller PII");

    // Initiate transfer to buyer@test.in
    const inviteToken = generateOpaqueToken();
    const inviteHash = hashOpaqueToken(inviteToken, hmacKey);
    const buyerEmailHash = hashRecipientEmail("buyer@test.in", hmacKey);

    await db.query(
      `SELECT public.initiate_transfer_tx($1::uuid, $2::uuid, $3, $4, 7, 'req-t-init')`,
      [SELLER, deviceId, buyerEmailHash, inviteHash]
    );

    // Wrong email rejected
    await expect(
      db.query(`SELECT public.accept_transfer_tx($1::uuid, $2, $3, 'req-t-bad')`, [
        BUYER,
        inviteHash,
        hashRecipientEmail("impostor@test.in", hmacKey)
      ])
    ).rejects.toThrow(/FORBIDDEN/);

    // Buyer accepts transfer
    await db.query(`SELECT public.accept_transfer_tx($1::uuid, $2, $3, 'req-t-ok')`, [
      BUYER,
      inviteHash,
      buyerEmailHash
    ]);

    // 1. Seller immediately loses access to the device and share link is revoked
    const sellerDevices = await asAuthenticatedUser(db, SELLER, async (tx) => {
      return (await tx.query(`SELECT id FROM public.devices`)).rows;
    });
    expect(sellerDevices).toHaveLength(0);

    const shareAfterTransfer = (
      await db.query<{ res: unknown }>(`SELECT public.resolve_share_link_tx($1) AS res`, [shareHash])
    ).rows[0]!.res;
    expect(shareAfterTransfer).toBeNull();

    // 2. Buyer sees the device and inherited repair record, but NOT seller's profile PII or ownership row
    const buyerDevices = await asAuthenticatedUser(db, BUYER, async (tx) => {
      return (await tx.query(`SELECT fixspin_id FROM public.devices`)).rows;
    });
    expect(buyerDevices).toHaveLength(1);

    const buyerRepairRecords = await asAuthenticatedUser(db, BUYER, async (tx) => {
      return (await tx.query(`SELECT summary FROM public.repair_records`)).rows;
    });
    expect(buyerRepairRecords).toHaveLength(1);

    const buyerSellerProfile = await asAuthenticatedUser(db, BUYER, async (tx) => {
      return (await tx.query(`SELECT display_name FROM public.profiles WHERE id = $1`, [SELLER])).rows;
    });
    expect(buyerSellerProfile).toHaveLength(0);

    const buyerOwnershipRows = await asAuthenticatedUser(db, BUYER, async (tx) => {
      return (await tx.query(`SELECT owner_id FROM public.device_ownerships`)).rows;
    });
    expect(buyerOwnershipRows).toEqual([{ owner_id: BUYER }]);
  });
});
