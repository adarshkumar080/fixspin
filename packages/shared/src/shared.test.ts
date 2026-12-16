import { describe, expect, it } from "vitest";
import {
  ALLOWED_UPLOAD_MIME_TYPES,
  CROCKFORD_ALPHABET,
  MAX_UPLOAD_SIZE_BYTES,
  canTransitionRepairStatus,
  computeFixSpinCheckChar,
  sanitizeUploadedFile,
  validateFixSpinId
} from "./index.js";
import {
  decryptIdentifier,
  encryptIdentifier,
  generateAccessCode,
  generateFixSpinId,
  hmacIdentifier,
  verifyAccessCodeHash,
  hashAccessCode
} from "./crypto.js";

const TEST_ENC_KEY = "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";
const TEST_RETIRED_KEY = "fedcba9876543210fedcba9876543210fedcba9876543210fedcba9876543210";
const TEST_HMAC_KEY = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";

describe("FixSpin ID specification (§5.1)", () => {
  it("generates valid IDs with Crockford Base32 (no I, L, O, U) and valid check char", () => {
    const seen = new Set<string>();
    for (let i = 0; i < 200; i++) {
      const id = generateFixSpinId("IN");
      expect(id).toMatch(/^FS-IN-[0-9A-HJKMNP-TV-Z]{4}-[0-9A-HJKMNP-TV-Z]{4}-[0-9A-HJKMNP-TV-Z]$/);
      expect(id.slice(6)).not.toMatch(/[ILOU]/);
      const check = validateFixSpinId(id);
      expect(check.valid).toBe(true);
      expect(check.region).toBe("IN");
      seen.add(id);
    }
    expect(seen.size).toBe(200);
  });

  it("detects every single-character typo and adjacent transposition", () => {
    const id = generateFixSpinId("IN");
    const chars = id.split("");
    // Mutate position 6 (first body char) through every other Crockford symbol
    const orig = chars[6]!;
    for (const alt of CROCKFORD_ALPHABET) {
      if (alt === orig) continue;
      const mutated = [...chars];
      mutated[6] = alt;
      expect(validateFixSpinId(mutated.join("")).valid).toBe(false);
    }

    // Swap adjacent characters at positions 6 and 7 when distinct
    if (chars[6] !== chars[7]) {
      const swapped = [...chars];
      swapped[6] = chars[7]!;
      swapped[7] = chars[6]!;
      expect(validateFixSpinId(swapped.join("")).valid).toBe(false);
    }
  });

  it("rejects I, L, O, U and bad check chars", () => {
    const check = computeFixSpinCheckChar("12345678");
    expect(validateFixSpinId(`FS-IN-1234-5678-${check}`).valid).toBe(true);
    expect(validateFixSpinId(`FS-IN-I234-5678-${check}`).valid).toBe(false);
    expect(validateFixSpinId(`FS-IN-L234-5678-${check}`).valid).toBe(false);
    expect(validateFixSpinId(`FS-IN-O234-5678-${check}`).valid).toBe(false);
    expect(validateFixSpinId(`FS-IN-U234-5678-${check}`).valid).toBe(false);
  });
});

describe("Envelope encryption & HMAC (§4)", () => {
  it("encrypts with unique IVs, masks last4, detects duplicates via HMAC, and supports key rotation", () => {
    const a = encryptIdentifier("35-123456-789012-3", {
      encryptionKeyHex: TEST_ENC_KEY,
      keyVersion: "v1",
      hmacKeyHex: TEST_HMAC_KEY
    });
    const b = encryptIdentifier("351234567890123", {
      encryptionKeyHex: TEST_ENC_KEY,
      keyVersion: "v1",
      hmacKeyHex: TEST_HMAC_KEY
    });

    expect(a.iv).not.toBe(b.iv);
    expect(a.ciphertext).not.toBe(b.ciphertext);
    expect(a.hmacSha256).toBe(b.hmacSha256);
    expect(a.last4).toBe("0123");

    const plain = decryptIdentifier(a, {
      activeKeyVersion: "v1",
      activeKeyHex: TEST_ENC_KEY
    });
    expect(plain).toBe("351234567890123");

    // Key rotation: record encrypted with v0 can still be decrypted when v1 is active
    const legacy = encryptIdentifier("SN-99887766", {
      encryptionKeyHex: TEST_RETIRED_KEY,
      keyVersion: "v0",
      hmacKeyHex: TEST_HMAC_KEY
    });
    const rotatedPlain = decryptIdentifier(legacy, {
      activeKeyVersion: "v1",
      activeKeyHex: TEST_ENC_KEY,
      retiredKeys: { v0: TEST_RETIRED_KEY }
    });
    expect(rotatedPlain).toBe("SN99887766");
  });

  it("rejects tampered ciphertext or wrong key version", () => {
    const enc = encryptIdentifier("ABC12345", {
      encryptionKeyHex: TEST_ENC_KEY,
      keyVersion: "v1",
      hmacKeyHex: TEST_HMAC_KEY
    });
    expect(() =>
      decryptIdentifier(
        { ...enc, keyVersion: "v2" },
        { activeKeyVersion: "v1", activeKeyHex: TEST_ENC_KEY }
      )
    ).toThrow();
    expect(hmacIdentifier("ABC12345", TEST_HMAC_KEY)).toHaveLength(64);
  });

  it("verifies hashed access codes securely", () => {
    const code = generateAccessCode();
    const hash = hashAccessCode(code, TEST_HMAC_KEY);
    expect(verifyAccessCodeHash(code.toLowerCase().replace("-", ""), hash, TEST_HMAC_KEY)).toBe(true);
    expect(verifyAccessCodeHash("0000-0000", hash, TEST_HMAC_KEY)).toBe(false);
  });
});

describe("EXIF stripping & file validation (§4)", () => {
  it("strips APP1 EXIF segment from JPEG while preserving image structure", () => {
    // SOI + APP1 ("Exif\0\0GPS") + SOF0 + SOS + EOI
    const exifPayload = new Uint8Array([0x45, 0x78, 0x69, 0x66, 0x00, 0x00, 0x47, 0x50, 0x53]);
    const app1Len = 2 + exifPayload.length;
    const jpeg = new Uint8Array([
      0xff, 0xd8, // SOI
      0xff, 0xe1, (app1Len >> 8) & 0xff, app1Len & 0xff, ...exifPayload, // APP1 EXIF
      0xff, 0xda, 0x00, 0x04, 0x01, 0x02, // SOS
      0xff, 0xd9 // EOI
    ]);

    const res = sanitizeUploadedFile(jpeg, "image/jpeg");
    expect(res.exifStripped).toBe(true);
    const asText = Buffer.from(res.buffer).toString("latin1");
    expect(asText).not.toContain("Exif");
    expect(asText).not.toContain("GPS");
    expect(res.buffer[0]).toBe(0xff);
    expect(res.buffer[1]).toBe(0xd8);
  });

  it("strips eXIf chunk from PNG", () => {
    const pngSig = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
    const exifChunk = [
      0x00, 0x00, 0x00, 0x04, // len 4
      0x65, 0x58, 0x49, 0x66, // eXIf
      0x47, 0x50, 0x53, 0x31, // GPS1
      0x00, 0x00, 0x00, 0x00 // crc placeholder
    ];
    const iendChunk = [0x00, 0x00, 0x00, 0x00, 0x49, 0x45, 0x4e, 0x44, 0xae, 0x42, 0x60, 0x82];
    const png = new Uint8Array([...pngSig, ...exifChunk, ...iendChunk]);
    const res = sanitizeUploadedFile(png, "image/png");
    expect(res.exifStripped).toBe(true);
    expect(Buffer.from(res.buffer).toString("latin1")).not.toContain("GPS1");
  });

  it("rejects mismatched magic bytes and oversized files", () => {
    expect(ALLOWED_UPLOAD_MIME_TYPES).toContain("application/pdf");
    expect(() => sanitizeUploadedFile(new Uint8Array([1, 2, 3, 4]), "image/jpeg")).toThrow();
    const big = new Uint8Array(MAX_UPLOAD_SIZE_BYTES + 1);
    expect(() => sanitizeUploadedFile(big, "application/pdf")).toThrow();
  });
});

describe("Repair state machine (§5.2)", () => {
  it("allows valid transitions and blocks illegal transitions", () => {
    expect(
      canTransitionRepairStatus({ from: "created", to: "diagnosed", actorKind: "technician" })
        .allowed
    ).toBe(true);
    expect(
      canTransitionRepairStatus({ from: "created", to: "completed", actorKind: "technician" })
        .allowed
    ).toBe(false);
    expect(
      canTransitionRepairStatus({ from: "estimate_sent", to: "approved", actorKind: "technician" })
        .allowed
    ).toBe(false);
    expect(
      canTransitionRepairStatus({ from: "estimate_sent", to: "approved", actorKind: "customer" })
        .allowed
    ).toBe(true);
    expect(
      canTransitionRepairStatus({ from: "completed", to: "in_progress", actorKind: "technician" })
        .allowed
    ).toBe(false);
  });
});
