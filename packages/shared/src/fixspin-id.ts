/**
 * Crockford Base32 alphabet excluding I, L, O, U per FixSpin ID spec (§5.1).
 * 32 symbols = 5 bits per character.
 */
export const CROCKFORD_ALPHABET = "0123456789ABCDEFGHJKMNPQRSTVWXYZ" as const;

/**
 * Format: FS-<REGION>-<4_CROCKFORD>-<4_CROCKFORD>-<CHECK>
 * Example: FS-IN-7K3M-9P2Q-R
 * Body has 8 CSPRNG Crockford characters (= 40 bits of entropy),
 * followed by 1 GF(32) check character.
 */
export const FIXSPIN_ID_REGEX =
  /^FS-([A-Z]{2})-([0-9A-HJKMNP-TV-Z]{4})-([0-9A-HJKMNP-TV-Z]{4})-([0-9A-HJKMNP-TV-Z])$/;

// Distinct powers of alpha in GF(32) modulo x^5 + x^2 + 1 (0x25): [1, 2, 4, 8, 16, 5, 10, 20]
const GF32_WEIGHTS = [1, 2, 4, 8, 16, 5, 10, 20] as const;

function gf32Mul(a: number, b: number): number {
  let x = a;
  let y = b;
  let acc = 0;
  while (y > 0) {
    if (y & 1) acc ^= x;
    x <<= 1;
    if (x & 32) x ^= 0x25;
    y >>= 1;
  }
  return acc;
}

/**
 * Computes a GF(32) weighted check character over 8 Crockford Base32 symbols.
 * Detects 100% of single-character typos and 100% of character transpositions.
 */
export function computeFixSpinCheckChar(body8: string): string {
  if (body8.length !== 8) {
    throw new Error("FixSpin ID body must be exactly 8 Crockford Base32 characters");
  }
  let acc = 0;
  for (let i = 0; i < 8; i++) {
    const ch = body8[i];
    if (!ch) {
      throw new Error("Invalid character index");
    }
    const val = CROCKFORD_ALPHABET.indexOf(ch);
    if (val === -1) {
      throw new Error(`Invalid Crockford Base32 character: ${ch}`);
    }
    const weight = GF32_WEIGHTS[i] ?? 1;
    acc ^= gf32Mul(val, weight);
  }
  const checkChar = CROCKFORD_ALPHABET[acc];
  if (!checkChar) {
    throw new Error("Failed to compute check character");
  }
  return checkChar;
}

export function formatFixSpinId(regionCode: string, body8: string): string {
  const region = regionCode.toUpperCase();
  if (!/^[A-Z]{2}$/.test(region)) {
    throw new Error("Region code must be a 2-letter uppercase ISO code");
  }
  const cleanBody = body8.toUpperCase();
  const check = computeFixSpinCheckChar(cleanBody);
  return `FS-${region}-${cleanBody.slice(0, 4)}-${cleanBody.slice(4, 8)}-${check}`;
}

export function normalizeFixSpinIdInput(raw: string): string {
  return raw.trim().toUpperCase().replace(/\s+/g, "");
}

export function validateFixSpinId(raw: string): {
  valid: boolean;
  normalized?: string;
  region?: string;
  reason?: string;
} {
  const normalized = normalizeFixSpinIdInput(raw);
  const match = FIXSPIN_ID_REGEX.exec(normalized);
  if (!match) {
    return {
      valid: false,
      reason: "Expected format FS-XX-XXXX-XXXX-C using valid Crockford Base32 characters (no I, L, O, U)."
    };
  }
  const [, region, part1, part2, check] = match;
  if (!region || !part1 || !part2 || !check) {
    return { valid: false, reason: "Malformed FixSpin ID segments." };
  }
  const expected = computeFixSpinCheckChar(`${part1}${part2}`);
  if (check !== expected) {
    return {
      valid: false,
      reason: "Check character mismatch; please verify for typos."
    };
  }
  return { valid: true, normalized, region };
}
