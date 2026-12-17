import { createHmac, randomBytes, randomInt, timingSafeEqual } from "node:crypto";
import { getServerSecrets } from "@/lib/env";

const fallbackProcessSecret = randomBytes(32).toString("hex");
const usedNonces = new Map<string, number>();

function getCaptchaSecret(): Buffer {
  const { hmacKeyHex } = getServerSecrets();
  if (hmacKeyHex && /^[0-9a-fA-F]{64}$/.test(hmacKeyHex)) {
    return Buffer.from(hmacKeyHex, "hex");
  }
  return Buffer.from(fallbackProcessSecret, "hex");
}

function pruneExpiredNonces(nowMs: number) {
  for (const [nonce, exp] of usedNonces.entries()) {
    if (exp <= nowMs) usedNonces.delete(nonce);
  }
}

export interface CaptchaChallenge {
  question: string;
  challengeToken: string;
  expiresAt: string;
}

export function createHumanCaptchaChallenge(): CaptchaChallenge {
  const useSubtraction = randomInt(0, 2) === 1;
  let a = randomInt(2, 10);
  let b = randomInt(1, 10);
  if (useSubtraction && b > a) {
    [a, b] = [b, a];
  }
  const answer = useSubtraction ? a - b : a + b;
  const question = useSubtraction ? `${a} - ${b}` : `${a} + ${b}`;
  const exp = Date.now() + 10 * 60_000;
  const nonce = randomBytes(12).toString("hex");
  const payload = Buffer.from(JSON.stringify({ answer, exp, nonce }), "utf8").toString(
    "base64url"
  );
  const sig = createHmac("sha256", getCaptchaSecret()).update(payload).digest("base64url");

  return {
    question: `What is ${question}?`,
    challengeToken: `${payload}.${sig}`,
    expiresAt: new Date(exp).toISOString()
  };
}

export function verifyHumanCaptchaChallenge(args: {
  challengeToken: string;
  answer: string;
}): { ok: boolean; reason?: string } {
  const parts = args.challengeToken.trim().split(".");
  if (parts.length !== 2) {
    return { ok: false, reason: "Verification challenge expired. Please refresh and try again." };
  }
  const [payloadB64, sigB64] = parts;
  if (!payloadB64 || !sigB64) {
    return { ok: false, reason: "Invalid verification challenge." };
  }

  const expectedSig = createHmac("sha256", getCaptchaSecret())
    .update(payloadB64)
    .digest("base64url");
  const a = Buffer.from(sigB64, "utf8");
  const b = Buffer.from(expectedSig, "utf8");
  if (a.length !== b.length || !timingSafeEqual(a, b)) {
    return { ok: false, reason: "Invalid verification challenge. Please refresh." };
  }

  let parsed: { answer: number; exp: number; nonce: string };
  try {
    parsed = JSON.parse(Buffer.from(payloadB64, "base64url").toString("utf8")) as {
      answer: number;
      exp: number;
      nonce: string;
    };
  } catch {
    return { ok: false, reason: "Malformed verification challenge." };
  }

  const now = Date.now();
  pruneExpiredNonces(now);

  if (parsed.exp <= now) {
    return { ok: false, reason: "Verification challenge expired. Please solve the new one." };
  }
  if (usedNonces.has(parsed.nonce)) {
    return { ok: false, reason: "Verification already used. Please solve the new question." };
  }

  const numericAnswer = Number.parseInt(args.answer.trim(), 10);
  if (!Number.isFinite(numericAnswer) || numericAnswer !== parsed.answer) {
    return { ok: false, reason: "Incorrect verification answer. Please try again." };
  }

  usedNonces.set(parsed.nonce, parsed.exp);
  return { ok: true };
}
