import { NextResponse } from "next/server";
import { z } from "zod";
import { AppError, ERROR_CODES } from "@fixspin/shared";
import {
  getRequestId,
  requireAuthenticatedActor,
  toErrorResponse
} from "@/lib/request-context";
import { requireCryptoConfig } from "@/lib/env";
import { hashPhoneNumber, maskPhoneNumber, normalizePhoneNumber } from "@/lib/phone";

const UpdatePhoneSchema = z.object({
  phone: z.string().trim().min(10, "Enter a valid 10-digit mobile number").max(20)
});

export async function POST(req: Request) {
  const requestId = getRequestId(req);
  try {
    const { actor, db } = await requireAuthenticatedActor(req);
    const body = await req.json().catch(() => null);
    const parsed = UpdatePhoneSchema.safeParse(body);
    if (!parsed.success) {
      throw new AppError(
        ERROR_CODES.VALIDATION_ERROR,
        parsed.error.issues[0]?.message ?? "Enter a valid mobile number.",
        400
      );
    }

    const normalized = normalizePhoneNumber(parsed.data.phone);
    if (!normalized) {
      throw new AppError(ERROR_CODES.VALIDATION_ERROR, "Enter a valid 10-digit mobile number.", 400);
    }

    const cryptoCfg = requireCryptoConfig();
    const phoneHash = hashPhoneNumber(normalized, cryptoCfg.hmacKeyHex);
    const phoneMasked = maskPhoneNumber(normalized);

    await db.collection("users").updateOne(
      { id: actor.id },
      { $set: { phoneHash, phoneMasked, updatedAt: new Date() } }
    );

    return NextResponse.json(
      { ok: true, phoneMasked },
      { headers: { "x-request-id": requestId } }
    );
  } catch (err) {
    return toErrorResponse(err, requestId);
  }
}
