import { NextResponse } from "next/server";
import { AppError, ERROR_CODES } from "@fixspin/shared";
import { getClientIp, getRequestId, toErrorResponse } from "@/lib/request-context";
import { enforceRateLimit } from "@/lib/rate-limit";
import {
  createHumanCaptchaChallenge,
  verifyHumanCaptchaChallenge
} from "@/lib/captcha";

export async function GET(req: Request) {
  const requestId = getRequestId(req);
  const challenge = createHumanCaptchaChallenge();
  return NextResponse.json(challenge, {
    headers: { "x-request-id": requestId, "cache-control": "no-store" }
  });
}

export async function POST(req: Request) {
  const requestId = getRequestId(req);
  try {
    await enforceRateLimit({
      key: `captcha:${getClientIp(req)}`,
      limit: 30,
      windowSeconds: 300
    });

    const body = (await req.json().catch(() => null)) as {
      challengeToken?: string;
      answer?: string;
    } | null;

    if (!body?.challengeToken || typeof body.answer !== "string") {
      throw new AppError(
        ERROR_CODES.VALIDATION_ERROR,
        "Please solve the quick math check before continuing.",
        400
      );
    }

    const res = verifyHumanCaptchaChallenge({
      challengeToken: body.challengeToken,
      answer: body.answer
    });

    if (!res.ok) {
      throw new AppError(
        ERROR_CODES.VALIDATION_ERROR,
        res.reason ?? "Verification failed.",
        400
      );
    }

    return NextResponse.json({ verified: true }, { headers: { "x-request-id": requestId } });
  } catch (err) {
    return toErrorResponse(err, requestId);
  }
}
