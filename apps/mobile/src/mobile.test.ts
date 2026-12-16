import { describe, expect, it } from "vitest";
import { classifyScannedPayload } from "@fixspin/shared";
import {
  validateDeviceRegistrationForMobile,
  validateEstimateDecisionForMobile,
  validateRepairCreationForMobile
} from "./lib/api-client";

describe("Phase 5 — Mobile App Shared Schema & Scanner Integration", () => {
  it("validates device registration, repair creation, and estimate approval via @fixspin/shared", () => {
    const devOk = validateDeviceRegistrationForMobile({
      category: "smartphone",
      brand: "Nothing",
      model: "Phone (2)"
    });
    expect(devOk.success).toBe(true);

    const devBad = validateDeviceRegistrationForMobile({
      category: "smartphone",
      brand: "",
      model: "Phone (2)"
    });
    expect(devBad.success).toBe(false);

    const repairOk = validateRepairCreationForMobile({
      deviceId: "11111111-1111-4111-8111-111111111111",
      grantId: "22222222-2222-4222-8222-222222222222",
      intakeNotes: "Speaker distortion on calls"
    });
    expect(repairOk.success).toBe(true);

    const decisionOk = validateEstimateDecisionForMobile({
      estimateId: "33333333-3333-4333-8333-333333333333",
      decision: "approved"
    });
    expect(decisionOk.success).toBe(true);
  });

  it("uses shared untrusted scanner classifier blocking external URLs", () => {
    const urlRes = classifyScannedPayload("https://malicious.example/login");
    expect(urlRes.kind).toBe("untrusted_url");
  });
});
