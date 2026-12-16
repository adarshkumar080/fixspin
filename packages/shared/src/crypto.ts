import {
  createCipheriv,
  createDecipheriv,
  createHmac,
  randomBytes,
  randomInt,
  timingSafeEqual
} from "node:crypto";
import { CROCKFORD_ALPHABET, formatFixSpinId } from "./fixspin-id.js";

/**
 * Generates a FixSpin ID with 40 bits of CSPRNG entropy (8 Crockford Base32 chars)
 * plus a Mod-31 check character: FS-<REGION>-XXXX-XXXX-C.
 */
export function generateFixSpinId(regionCode = "IN"): string {
  let body8 = "";
  for (let i = 0; i < 8; i++) {
    body8 += CROCKFORD_ALPHABET[randomInt(0, 32)] ?? "0";
  }
  return formatFixSpinId(regionCode, body8);
}

/**
 * Generates an owner-issued short-lived lookup code (8 Crockford chars, ~40 bits entropy).
 */
export function generateAccessCode(): string {
  let raw = "";
  for (let i = 0; i < 8; i++) {
    raw += CROCKFORD_ALPHABET[randomInt(0, 32)] ?? "0";
  }
  return `${raw.slice(0, 4)}-${raw.slice(4, 8)}`;
}

export function normalizeAccessCode(code: string): string {
  return code.trim().toUpperCase().replace(/[^0-9A-Z]/g, "");
}

export function hashAccessCode(code: string, hmacKeyHex: string): string {
  const key = parseHexKey(hmacKeyHex, "FIXSPIN_IDENTIFIER_HMAC_KEY");
  return createHmac("sha256", key)
    .update(`access-code:${normalizeAccessCode(code)}`)
    .digest("hex");
}

export function generateOpaqueToken(): string {
  return randomBytes(24).toString("base64url");
}

export function hashOpaqueToken(token: string, hmacKeyHex: string): string {
  const key = parseHexKey(hmacKeyHex, "FIXSPIN_IDENTIFIER_HMAC_KEY");
  return createHmac("sha256", key).update(`token:${token.trim()}`).digest("hex");
}

export function hashRecipientEmail(email: string, hmacKeyHex: string): string {
  const key = parseHexKey(hmacKeyHex, "FIXSPIN_IDENTIFIER_HMAC_KEY");
  return createHmac("sha256", key)
    .update(`email:${email.trim().toLowerCase()}`)
    .digest("hex");
}

export function verifyAccessCodeHash(
  candidateCode: string,
  expectedHashHex: string,
  hmacKeyHex: string
): boolean {
  const candidateHash = hashAccessCode(candidateCode, hmacKeyHex);
  const a = Buffer.from(candidateHash, "hex");
  const b = Buffer.from(expectedHashHex, "hex");
  if (a.length !== b.length) return false;
  return timingSafeEqual(a, b);
}

export function normalizeIdentifier(value: string): string {
  return value.trim().toUpperCase().replace(/[^A-Z0-9]/g, "");
}

export function extractIdentifierLast4(normalizedValue: string): string {
  if (normalizedValue.length <= 4) return normalizedValue;
  return normalizedValue.slice(-4);
}

export function hmacIdentifier(normalizedValue: string, hmacKeyHex: string): string {
  const key = parseHexKey(hmacKeyHex, "FIXSPIN_IDENTIFIER_HMAC_KEY");
  return createHmac("sha256", key)
    .update(`identifier:${normalizedValue}`)
    .digest("hex");
}

export interface EncryptedIdentifier {
  ciphertext: string;
  iv: string;
  authTag: string;
  keyVersion: string;
  hmacSha256: string;
  last4: string;
}

export function encryptIdentifier(
  plaintextIdentifier: string,
  opts: {
    encryptionKeyHex: string;
    keyVersion: string;
    hmacKeyHex: string;
  }
): EncryptedIdentifier {
  const normalized = normalizeIdentifier(plaintextIdentifier);
  if (normalized.length < 4) {
    throw new Error("Normalized identifier must be at least 4 characters.");
  }
  const key = parseHexKey(opts.encryptionKeyHex, "FIXSPIN_ENCRYPTION_KEY");
  const iv = randomBytes(12); // 96-bit GCM nonce
  const cipher = createCipheriv("aes-256-gcm", key, iv);
  cipher.setAAD(Buffer.from(opts.keyVersion, "utf8"));
  const encrypted = Buffer.concat([
    cipher.update(normalized, "utf8"),
    cipher.final()
  ]);
  const authTag = cipher.getAuthTag();

  return {
    ciphertext: encrypted.toString("base64"),
    iv: iv.toString("base64"),
    authTag: authTag.toString("base64"),
    keyVersion: opts.keyVersion,
    hmacSha256: hmacIdentifier(normalized, opts.hmacKeyHex),
    last4: extractIdentifierLast4(normalized)
  };
}

export function decryptIdentifier(
  payload: {
    ciphertext: string;
    iv: string;
    authTag: string;
    keyVersion: string;
  },
  opts: {
    activeKeyVersion: string;
    activeKeyHex: string;
    retiredKeys?: Record<string, string>;
  }
): string {
  const keyHex =
    payload.keyVersion === opts.activeKeyVersion
      ? opts.activeKeyHex
      : opts.retiredKeys?.[payload.keyVersion];

  if (!keyHex) {
    throw new Error(`No encryption key configured for key version '${payload.keyVersion}'.`);
  }

  const key = parseHexKey(keyHex, `keyVersion:${payload.keyVersion}`);
  const iv = Buffer.from(payload.iv, "base64");
  const authTag = Buffer.from(payload.authTag, "base64");
  const ciphertext = Buffer.from(payload.ciphertext, "base64");

  const decipher = createDecipheriv("aes-256-gcm", key, iv);
  decipher.setAAD(Buffer.from(payload.keyVersion, "utf8"));
  decipher.setAuthTag(authTag);

  const decrypted = Buffer.concat([
    decipher.update(ciphertext),
    decipher.final()
  ]);
  return decrypted.toString("utf8");
}

function parseHexKey(hex: string, label: string): Buffer {
  const clean = hex.trim();
  if (!/^[0-9a-fA-F]{64}$/.test(clean)) {
    throw new Error(`${label} must be a 64-character hex string (32 bytes).`);
  }
  return Buffer.from(clean, "hex");
}
