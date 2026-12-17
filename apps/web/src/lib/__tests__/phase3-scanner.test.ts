import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Db } from "mongodb";
import { classifyScannedPayload } from "@fixspin/shared";
import { hmacIdentifier, normalizeIdentifier } from "@fixspin/shared/crypto";
import { createMemoryMongoDb, seedTestUser } from "@/lib/__tests__/mongo-memory-db";
import { registerDeviceInMongo } from "@/lib/services/device-service";
import { mapCameraErrorToState } from "@/components/qr-scanner-client";

const activeDbRef: { db: Db | null } = { db: null };

vi.mock("@/lib/db/mongo", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/db/mongo")>();
  return {
    ...actual,
    getDb: async () => activeDbRef.db!,
    runInMongoTransaction: async <T>(fn: (db: Db) => Promise<T>) => fn(activeDbRef.db!)
  };
});

describe("Phase 3 — QR/Barcode Scanner & Duplicate Identifier Detection", () => {
  let db: Db;

  beforeEach(async () => {
    process.env.FIXSPIN_ENCRYPTION_KEY =
      "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";
    process.env.FIXSPIN_IDENTIFIER_HMAC_KEY =
      "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
    process.env.FIXSPIN_ENCRYPTION_KEY_VERSION = "v1";

    db = await createMemoryMongoDb("fixspin_phase3");
    activeDbRef.db = db;
    await seedTestUser(db, {
      id: "11111111-1111-4111-8111-111111111111",
      email: "owner@test.in",
      displayName: "Owner"
    });
  });

  it("handles camera denied and no camera error states gracefully", () => {
    expect(mapCameraErrorToState({ name: "NotAllowedError" })).toBe("camera_denied");
    expect(mapCameraErrorToState({ name: "NotFoundError" })).toBe("no_camera");
    expect(mapCameraErrorToState(new Error("unknown"))).toBe("unsupported");
  });

  it("detects duplicate vs unknown identifier via HMAC without exposing plaintext or owner", async () => {
    const scanned = classifyScannedPayload("351234567890123");
    expect(scanned.kind).toBe("barcode_identifier");

    await registerDeviceInMongo({
      db,
      actorId: "11111111-1111-4111-8111-111111111111",
      actorRole: "customer",
      idempotencyKey: null,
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
    const dupCount = await db
      .collection("device_identifiers")
      .countDocuments({ hmacSha256: dupHmac });
    expect(dupCount).toBe(1);

    const unknownHmac = hmacIdentifier(
      normalizeIdentifier("999999999999999"),
      process.env.FIXSPIN_IDENTIFIER_HMAC_KEY!
    );
    const unknownCount = await db
      .collection("device_identifiers")
      .countDocuments({ hmacSha256: unknownHmac });
    expect(unknownCount).toBe(0);
  });
});
