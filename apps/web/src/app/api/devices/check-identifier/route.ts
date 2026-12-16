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
import { getSupabaseAdminClient } from "@/lib/supabase/admin";

export async function POST(req: Request) {
  const requestId = getRequestId(req);
  try {
    const { actor } = await requireAuthenticatedActor();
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

    const admin = getSupabaseAdminClient();
    const { count, error } = await admin
      .from("device_identifiers")
      .select("id", { count: "exact", head: true })
      .eq("identifier_type", parsed.data.identifierType)
      .eq("hmac_sha256", hmacSha256);

    if (error) {
      throw new AppError(ERROR_CODES.INTERNAL_ERROR, "Unable to verify identifier.", 500);
    }

    return NextResponse.json(
      { duplicateMatch: (count ?? 0) > 0 },
      { headers: { "x-request-id": requestId } }
    );
  } catch (err) {
    return toErrorResponse(err, requestId);
  }
}
