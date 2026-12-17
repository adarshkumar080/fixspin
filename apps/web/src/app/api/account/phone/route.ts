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

    const taken = await db.collection<{ id: string }>("users").findOne({
      phoneHash,
      id: { $ne: actor.id },
      isAnonymized: { $ne: true }
    });
    if (taken) {
      throw new AppError(
        ERROR_CODES.CONFLICT,
        "This mobile number is already linked to another FixSpin account.",
        409
      );
    }

    const now = new Date();
    await db.collection("users").updateOne(
      { id: actor.id },
      { $set: { phoneHash, phoneMasked, updatedAt: now } }
    );

    // Sync owner phone hash across all currently owned devices
    const owned = await db
      .collection<{ deviceId: string }>("device_ownerships")
      .find({ ownerId: actor.id, endedAt: null })
      .toArray();
    if (owned.length > 0) {
      await db.collection("devices").updateMany(
        { id: { $in: owned.map((o) => o.deviceId) } },
        { $set: { ownerPhoneHash: phoneHash, ownerPhoneMasked: phoneMasked, updatedAt: now } }
      );
    }

    return NextResponse.json(
      { ok: true, phoneMasked },
      { headers: { "x-request-id": requestId } }
    );
  } catch (err) {
    return toErrorResponse(err, requestId);
  }
}
