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
const ADMIN = "99999999-9999-4999-8999-999999999999";

describe("Phase 6 — Subscriptions Isolation & Privacy-Safe Aggregate Analytics", () => {
  let db: PGlite;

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
      "202612060005_phase4_transfers_sharing.sql",
      "202612060006_phase6_growth.sql",
      "202612100001_shop_onboarding_and_razorpay.sql",
      "202612100002_account_backup_emails.sql"
    ]);

    await createTestUser(db, { id: CUST_A, email: "a@test.in", displayName: "Secret Name" });
    await createTestUser(db, { id: CUST_B, email: "b@test.in", displayName: "Other" });
    await createTestUser(db, {
      id: ADMIN,
      email: "admin@test.in",
      displayName: "Admin",
      role: "platform_admin"
    });
  });

  afterEach(async () => {
    if (db) await db.close();
  });

  it("isolates subscriptions by subject and restricts privacy-safe aggregate stats to platform_admin", async () => {
    await db.query(
      `INSERT INTO public.subscriptions (subject_type, subject_id, plan_code, status)
       VALUES ('user', $1, 'customer_free', 'active')`,
      [CUST_A]
    );

    const ownSub = await asAuthenticatedUser(db, CUST_A, async (tx) => {
      return (await tx.query(`SELECT plan_code FROM public.subscriptions`)).rows;
    });
    expect(ownSub).toEqual([{ plan_code: "customer_free" }]);

    const otherSub = await asAuthenticatedUser(db, CUST_B, async (tx) => {
      return (await tx.query(`SELECT plan_code FROM public.subscriptions`)).rows;
    });
    expect(otherSub).toHaveLength(0);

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

    await registerDeviceWithRetry({
      txPort,
      actorId: CUST_A,
      actorRole: "customer",
      requestId: "req-p6-dev",
      rawInput: {
        category: "smartphone",
        brand: "Samsung",
        model: "S24",
        identifiers: [{ identifierType: "imei", value: "359988776655443" }]
      }
    });

    // Non-admin blocked from aggregate stats
    await expect(
      db.query(`SELECT public.get_platform_aggregate_stats($1::uuid)`, [CUST_A])
    ).rejects.toThrow(/FORBIDDEN/);

    // Admin gets aggregate counts with zero PII or serial/IMEI
    const statsRes = (
      await db.query<{ stats: { activeDevices: number; devicesByCategory: Record<string, number> } }>(
        `SELECT public.get_platform_aggregate_stats($1::uuid) AS stats`,
        [ADMIN]
      )
    ).rows[0]!.stats;
    expect(statsRes.activeDevices).toBe(1);
    expect(statsRes.devicesByCategory.smartphone).toBe(1);
    const serialized = JSON.stringify(statsRes);
    expect(serialized).not.toContain("Secret Name");
    expect(serialized).not.toContain("359988776655443");
  });

  it("allows an authenticated user to atomically onboard only their own shop account", async () => {
    const businessId = await asAuthenticatedUser(db, CUST_A, async (tx) => {
      const result = await tx.query<{ id: string }>(
        `SELECT public.onboard_shop_account_tx($1::uuid, $2, $3, $4, $5) AS id`,
        [CUST_A, "Repair House", "Pune", "IN", "shop-onboard-test"]
      );
      return result.rows[0]!.id;
    });

    const owner = await db.query<{ role: string }>(
      `SELECT role FROM public.profiles WHERE id = $1`,
      [CUST_A]
    );
    expect(owner.rows[0]?.role).toBe("shop_admin");

    const membership = await db.query<{ status: string; member_role: string }>(
      `SELECT status, member_role FROM public.business_members
       WHERE business_id = $1 AND user_id = $2`,
      [businessId, CUST_A]
    );
    expect(membership.rows).toEqual([{ status: "active", member_role: "shop_admin" }]);

    await expect(
      asAuthenticatedUser(db, CUST_B, async (tx) => {
        await tx.query(
          `SELECT public.onboard_shop_account_tx($1::uuid, $2, $3, $4, $5)`,
          [CUST_A, "Unauthorized Shop", null, "IN", "shop-onboard-forbidden"]
        );
      })
    ).rejects.toThrow(/FORBIDDEN/);
  });

  it("limits each account to one verified backup contact and isolates it from other users", async () => {
    await db.query(
      `INSERT INTO public.profile_contact_emails
       (user_id, email, email_normalized, verification_token_hash, verification_expires_at)
       VALUES ($1, $2, $3, $4, now() + interval '15 minutes')`,
      [CUST_A, "backup@test.in", "backup@test.in", "a".repeat(64)]
    );

    const ownContact = await asAuthenticatedUser(db, CUST_A, async (tx) => {
      return (await tx.query(`SELECT email FROM public.profile_contact_emails`)).rows;
    });
    expect(ownContact).toEqual([{ email: "backup@test.in" }]);

    const otherContact = await asAuthenticatedUser(db, CUST_B, async (tx) => {
      return (await tx.query(`SELECT email FROM public.profile_contact_emails`)).rows;
    });
    expect(otherContact).toHaveLength(0);

    await expect(
      db.query(
        `INSERT INTO public.profile_contact_emails
         (user_id, email, email_normalized, verification_token_hash, verification_expires_at)
         VALUES ($1, $2, $3, $4, now() + interval '15 minutes')`,
        [CUST_A, "second@test.in", "second@test.in", "b".repeat(64)]
      )
    ).rejects.toThrow(/duplicate key/i);

    await expect(
      db.query(
        `INSERT INTO public.profile_contact_emails
         (user_id, email, email_normalized, verification_token_hash, verification_expires_at)
         VALUES ($1, $2, $3, $4, now() + interval '15 minutes')`,
        [CUST_B, "a@test.in", "a@test.in", "c".repeat(64)]
      )
    ).rejects.toThrow(/Backup email is already a sign-in email/);

    await expect(
      db.query(
        `INSERT INTO auth.users (id, email) VALUES ($1, $2)`,
        ["33333333-3333-4333-8333-333333333333", "backup@test.in"]
      )
    ).rejects.toThrow(/Sign-in email is already registered as a backup contact/);

    await expect(
      db.query(`UPDATE auth.users SET email = $1 WHERE id = $2`, ["backup@test.in", CUST_A])
    ).rejects.toThrow(/Sign-in email is already registered as a backup contact/);
  });
});
