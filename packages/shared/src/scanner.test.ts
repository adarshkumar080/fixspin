import { describe, expect, it } from "vitest";
import { classifyScannedPayload } from "./scanner.js";
import { generateFixSpinId } from "./crypto.js";

describe("QR & Barcode Untrusted Payload Classifier (Phase 3)", () => {
  it("recognizes valid FixSpin ID QR payload", () => {
    const id = generateFixSpinId("IN");
    const res = classifyScannedPayload(id);
    expect(res).toEqual({
      kind: "fixspin_id",
      fixspinId: id,
      region: "IN"
    });
  });

  it("blocks generic and dangerous URLs without ever treating them as FixSpin IDs", () => {
    for (const url of [
      "https://evil.example/phish",
      "http://localhost:3000/steal",
      "javascript:alert(1)",
      "www.example.com/qr"
    ]) {
      const res = classifyScannedPayload(url);
      expect(res.kind).toBe("untrusted_url");
      if (res.kind === "untrusted_url") {
        expect(res.blocked).toBe(true);
      }
    }
  });

  it("rejects damaged/typo FixSpin IDs", () => {
    const id = generateFixSpinId("IN");
    const damaged = `${id.slice(0, -1)}${id.endsWith("0") ? "1" : "0"}`;
    const res = classifyScannedPayload(damaged);
    expect(res.kind).toBe("invalid_fixspin_id");
  });

  it("classifies barcodes, model-only codes, and plain text safely", () => {
    expect(classifyScannedPayload("351234567890123").kind).toBe("barcode_identifier");
    expect(classifyScannedPayload("8901234567890").kind).toBe("barcode_identifier");
    expect(classifyScannedPayload("A2890").kind).toBe("model_code");
    expect(classifyScannedPayload("Hello FixSpin note").kind).toBe("plain_text");
  });
});
