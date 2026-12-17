import { NextResponse } from "next/server";
import { AppError, ERROR_CODES, IdentifierInputSchema } from "@fixspin/shared";
import { hmacIdentifier, normalizeIdentifier } from "@fixspin/shared/crypto";
import {
  getClientIp,
  getRequestId,
  requireAuthenticatedActor,
  toErrorResponse
} from "@/lib/request-context";
import { enforceRateLimit } from "@/lib/rate-limit";
import { requireCryptoConfig } from "@/lib/env";

export async function POST(req: Request) {
  const requestId = getRequestId(req);
  try {
    const { actor, db } = await requireAuthenticatedActor(req);
    await enforceRateLimit({
      key: `check-ident:${actor.id}:${getClientIp(req)}`,
      limit: 15,
      windowSeconds: 300
    });

    const body = await req.json().catch(() => null);
    const parsed = IdentifierInputSchema.safeParse(body);
    if (!parsed.success) {
      throw new AppError(
        ERROR_CODES.VALIDATION_ERROR,
        parsed.error.issues[0]?.message ?? "Invalid identifier.",
        400
      );
    }

    const cryptoCfg = requireCryptoConfig();
    const normalized = normalizeIdentifier(parsed.data.value);
    const hmacSha256 = hmacIdentifier(normalized, cryptoCfg.hmacKeyHex);

    const match = await db.collection("device_identifiers").findOne(
      { identifierType: parsed.data.identifierType, hmacSha256 },
      { projection: { _id: 1 } }
    );

    return NextResponse.json(
      { duplicateMatch: Boolean(match) },
      { headers: { "x-request-id": requestId } }
    );
  } catch (err) {
    return toErrorResponse(err, requestId);
  }
}
