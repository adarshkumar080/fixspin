import { createHmac } from "node:crypto";

/**
 * Normalizes a mobile number to digits-only (e.g. "9876543210" or "+91 98765 43210" -> "9876543210" for 10-digit IN numbers).
 * Returns null if fewer than 10 digits or more than 15 digits.
 */
export function normalizePhoneNumber(raw: string): string | null {
  const digits = raw.replace(/\D/g, "");
  if (digits.length === 12 && digits.startsWith("91")) {
    return digits.slice(2);
  }
  if (digits.length === 11 && digits.startsWith("0")) {
    return digits.slice(1);
  }
  if (digits.length < 10 || digits.length > 15) {
    return null;
  }
  return digits;
}

export function hashPhoneNumber(normalizedPhone: string, hmacKeyHex: string): string {
  return createHmac("sha256", Buffer.from(hmacKeyHex, "hex"))
    .update(`phone:${normalizedPhone}`)
    .digest("hex");
}

export function maskPhoneNumber(normalizedPhone: string): string {
  const last4 = normalizedPhone.slice(-4);
  return `••••••${last4}`;
}
