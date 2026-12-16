import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { PGlite } from "@electric-sql/pglite";
import { classifyScannedPayload } from "@fixspin/shared";
import { hmacIdentifier, normalizeIdentifier } from "@fixspin/shared/crypto";
import { bootTestPostgres, createTestUser } from "@/lib/__tests__/pglite-helper";
import { registerDeviceWithRetry, type DeviceTxPort } from "@/lib/services/device-service";
import { mapCameraErrorToState } from "@/components/qr-scanner-client";

describe("Phase 3 — QR/Barcode Scanner & Duplicate Identifier Detection", () => {
  let db: PGlite;

  beforeEach(async () => {
    process.env.FIXSPIN_ENCRYPTION_KEY =
      "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";
    process.env.FIXSPIN_IDENTIFIER_HMAC_KEY =
      "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
    process.env.FIXSPIN_ENCRYPTION_KEY_VERSION = "v1";

    db = await bootTestPostgres(["202612060001_slice1_foundation.sql"]);
    await createTestUser(db, {
      id: "11111111-1111-4111-8111-111111111111",
      email: "owner@test.in",
      displayName: "Owner"
    });
  });

  afterEach(async () => {
    if (db) await db.close();
  });

  it("handles camera denied and no camera error states gracefully", () => {
    expect(mapCameraErrorToState({ name: "NotAllowedError" })).toBe("camera_denied");
    expect(mapCameraErrorToState({ name: "NotFoundError" })).toBe("no_camera");
    expect(mapCameraErrorToState(new Error("unknown"))).toBe("unsupported");
  });

  it("detects duplicate vs unknown identifier via HMAC without exposing plaintext or owner", async () => {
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

    const scanned = classifyScannedPayload("351234567890123");
    expect(scanned.kind).toBe("barcode_identifier");

    await registerDeviceWithRetry({
      txPort,
      actorId: "11111111-1111-4111-8111-111111111111",
      actorRole: "customer",
      requestId: "req-scan-dup",
      rawInput: {
        category: "smartphone",
        brand: "Apple",
        model: "iPhone 15",
        identifiers: [{ identifierType: "imei", value: "35-123456-789012-3" }]
      }
    });

    const dupHmac = hmacIdentifier(
      normalizeIdentifier("351234567890123"),
      process.env.FIXSPIN_IDENTIFIER_HMAC_KEY!
    );
    const dupRes = await db.query<{ count: string }>(
      `SELECT count(*) FROM public.device_identifiers WHERE hmac_sha256 = $1`,
      [dupHmac]
    );
    expect(Number(dupRes.rows[0]!.count)).toBe(1);

    const unknownHmac = hmacIdentifier(
      normalizeIdentifier("999999999999999"),
      process.env.FIXSPIN_IDENTIFIER_HMAC_KEY!
    );
    const unknownRes = await db.query<{ count: string }>(
      `SELECT count(*) FROM public.device_identifiers WHERE hmac_sha256 = $1`,
      [unknownHmac]
    );
    expect(Number(unknownRes.rows[0]!.count)).toBe(0);
  });
});
