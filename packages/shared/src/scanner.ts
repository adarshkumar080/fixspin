import { validateFixSpinId } from "./fixspin-id.js";

export type ScannedPayloadClassification =
  | {
      kind: "fixspin_id";
      fixspinId: string;
      region: string;
    }
  | {
      kind: "invalid_fixspin_id";
      raw: string;
      reason: string;
    }
  | {
      kind: "untrusted_url";
      blocked: true;
      reason: string;
    }
  | {
      kind: "barcode_identifier";
      value: string;
    }
  | {
      kind: "model_code";
      value: string;
    }
  | {
      kind: "plain_text";
      value: string;
    };

export type CameraScannerState =
  | "idle"
  | "starting"
  | "scanning"
  | "camera_denied"
  | "no_camera"
  | "unsupported";

const UNSAFE_URL_SCHEME_REGEX = /^(?:https?|javascript|data|vbscript|file|ftp|intent):/i;
const BARCODE_CANDIDATE_REGEX = /^[A-Z0-9][A-Z0-9-]{6,23}[A-Z0-9]$/i;
const MODEL_CODE_REGEX = /^[A-Z]{1,4}[0-9]{2,5}[A-Z0-9-]{0,6}$/i;

/**
 * Classifies any scanned QR or barcode payload as UNTRUSTED input (§8 Phase 3).
 * Never auto-opens URLs. Validates FixSpin IDs strictly against format + GF(32) check char.
 */
export function classifyScannedPayload(rawInput: string): ScannedPayloadClassification {
  const trimmed = rawInput.trim();
  if (!trimmed) {
    return { kind: "plain_text", value: "" };
  }

  // 1. Block any URL or URI scheme immediately — never auto-open
  if (
    UNSAFE_URL_SCHEME_REGEX.test(trimmed) ||
    /^www\./i.test(trimmed) ||
    trimmed.includes("://")
  ) {
    return {
      kind: "untrusted_url",
      blocked: true,
      reason: "External URLs in QR codes are blocked and never opened automatically."
    };
  }

  // 2. Check FixSpin ID format + GF(32) check character
  const upper = trimmed.toUpperCase().replace(/\s+/g, "");
  if (upper.startsWith("FS-")) {
    const check = validateFixSpinId(upper);
    if (check.valid && check.normalized && check.region) {
      return {
        kind: "fixspin_id",
        fixspinId: check.normalized,
        region: check.region
      };
    }
    return {
      kind: "invalid_fixspin_id",
      raw: trimmed,
      reason: check.reason ?? "Damaged or invalid FixSpin ID."
    };
  }

  // 3. Model-only code (e.g. A2890, SM-S918B, A065) vs barcode/serial/IMEI
  if (MODEL_CODE_REGEX.test(trimmed) && trimmed.length <= 10) {
    return {
      kind: "model_code",
      value: trimmed.toUpperCase()
    };
  }

  // 4. Barcode / numeric-alphanumeric serial/IMEI candidate (8..24 chars without spaces)
  if (!/\s/.test(trimmed) && BARCODE_CANDIDATE_REGEX.test(trimmed) && /\d{4,}/.test(trimmed)) {
    return {
      kind: "barcode_identifier",
      value: trimmed.toUpperCase()
    };
  }

  // 5. Fallback plain text
  return {
    kind: "plain_text",
    value: trimmed
  };
}
