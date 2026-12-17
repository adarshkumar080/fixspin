import { describe, expect, it } from "vitest";
import {
  createHumanCaptchaChallenge,
  verifyHumanCaptchaChallenge
} from "@/lib/captcha";

describe("Lightweight Human Check CAPTCHA", () => {
  it("accepts the right answer once and rejects replay, wrong answers, and tampering", () => {
    const challenge = createHumanCaptchaChallenge();
    expect(challenge.question).toMatch(/^What is \d+ [+-] \d+\?$/);

    const expr = challenge.question.replace("What is ", "").replace("?", "");
    const parts = expr.split(" ");
    const a = Number(parts[0]);
    const op = parts[1];
    const b = Number(parts[2]);
    const expected = op === "+" ? a + b : a - b;

    // Wrong answer rejected
    const wrong = verifyHumanCaptchaChallenge({
      challengeToken: challenge.challengeToken,
      answer: String(expected + 1)
    });
    expect(wrong.ok).toBe(false);

    // Tampered token rejected
    const tampered = verifyHumanCaptchaChallenge({
      challengeToken: `${challenge.challengeToken}tamper`,
      answer: String(expected)
    });
    expect(tampered.ok).toBe(false);

    // Correct answer accepted once
    const good = verifyHumanCaptchaChallenge({
      challengeToken: challenge.challengeToken,
      answer: String(expected)
    });
    expect(good.ok).toBe(true);

    // Replay rejected
    const replay = verifyHumanCaptchaChallenge({
      challengeToken: challenge.challengeToken,
      answer: String(expected)
    });
    expect(replay.ok).toBe(false);
  });
});
