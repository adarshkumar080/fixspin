import { createHmac, randomInt, randomUUID } from "node:crypto";
import { NextResponse } from "next/server";
import { z } from "zod";
import { AppError, DeviceCategorySchema, ERROR_CODES } from "@fixspin/shared";
import {
  getClientIp,
  getRequestId,
  requireAuthenticatedActor,
  toErrorResponse
} from "@/lib/request-context";
import { requireCryptoConfig } from "@/lib/env";
import { enforceRateLimit } from "@/lib/rate-limit";
import { getActiveUserBusinessIds, isActiveBusinessMember } from "@/lib/db/permissions";
import { hashPhoneNumber, maskPhoneNumber, normalizePhoneNumber } from "@/lib/phone";
import { writeAuditLog } from "@/lib/db/audit";

const RequestOtpSchema = z.object({
  action: z.literal("request_otp"),
  phone: z.string().trim().min(10).max(20),
  category: z.union([DeviceCategorySchema, z.literal("all")]).default("all")
});

const VerifyOtpSchema = z.object({
  action: z.literal("verify_otp"),
  challengeId: z.string().uuid(),
  otp: z.string().trim().regex(/^\d{6}$/, "Enter the 6-digit OTP."),
  grantTarget: z.enum(["self", "business"]).default("self"),
  businessId: z.string().uuid().optional()
});

function hashOtp(otp: string, hmacKeyHex: string): string {
  return createHmac("sha256", Buffer.from(hmacKeyHex, "hex"))
    .update(`shop_otp:${otp.trim()}`)
    .digest("hex");
}

export async function POST(req: Request) {
  const requestId = getRequestId(req);
  try {
    const { actor, db } = await requireAuthenticatedActor(req);

    const activeBusinessIds = await getActiveUserBusinessIds(db, actor.id);
    const isShopCapable =
      actor.role === "technician" ||
      actor.role === "shop_admin" ||
      actor.role === "platform_admin" ||
      activeBusinessIds.length > 0;

    if (!isShopCapable) {
      throw new AppError(
        ERROR_CODES.FORBIDDEN,
        "Only repair shop and technician accounts can look up customer devices.",
        403
      );
    }

    await enforceRateLimit({
      key: `shop:mobile-lookup:${actor.id}:${getClientIp(req)}`,
      limit: 20,
      windowSeconds: 300
    });

    const body = await req.json().catch(() => null);
    const cryptoCfg = requireCryptoConfig();

    if (body && typeof body === "object" && (body as { action?: string }).action === "request_otp") {
      const parsed = RequestOtpSchema.safeParse(body);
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

      const phoneHash = hashPhoneNumber(normalized, cryptoCfg.hmacKeyHex);
      const maskedPhone = maskPhoneNumber(normalized);
      const customer = await db
        .collection<{ id: string }>("users")
        .findOne({ phoneHash, isAnonymized: { $ne: true } });

      const challengeId = randomUUID();
      const now = new Date();
      const expiresAt = new Date(now.getTime() + 10 * 60_000);

      if (customer) {
        const otp = String(randomInt(100000, 1000000));
        const otpHash = hashOtp(otp, cryptoCfg.hmacKeyHex);

        await db.collection("shop_lookup_otps").insertOne({
          _id: challengeId as unknown as never,
          id: challengeId,
          userId: customer.id,
          requestedBy: actor.id,
          category: parsed.data.category,
          otpHash,
          expiresAt,
          usedAt: null,
          createdAt: now
        });

        await db.collection("notifications").insertOne({
          _id: randomUUID() as unknown as never,
          id: randomUUID(),
          userId: customer.id,
          type: "shop_lookup_otp",
          title: "Repair Shop Verification OTP",
          body: `Your 6-digit OTP is ${otp}. Share this code with the technician at the counter to let them view your ${parsed.data.category === "all" ? "registered devices" : parsed.data.category}. Valid for 10 minutes.`,
          readAt: null,
          createdAt: now
        });
      }

      return NextResponse.json(
        {
          challengeId,
          maskedPhone,
          message: "If this mobile number is registered, a 6-digit OTP has been sent to the customer's FixSpin notifications."
        },
        { headers: { "x-request-id": requestId } }
      );
    }

    const parsed = VerifyOtpSchema.safeParse(body);
    if (!parsed.success) {
      throw new AppError(
        ERROR_CODES.VALIDATION_ERROR,
        parsed.error.issues[0]?.message ?? "Enter a valid 6-digit OTP.",
        400
      );
    }

    if (
      parsed.data.grantTarget === "business" &&
      (!parsed.data.businessId || !(await isActiveBusinessMember(db, parsed.data.businessId, actor.id)))
    ) {
      throw new AppError(ERROR_CODES.FORBIDDEN, "Not an active member of the selected shop.", 403);
    }

    const otpHash = hashOtp(parsed.data.otp, cryptoCfg.hmacKeyHex);
    const now = new Date();
    const challenge = await db
      .collection<{
        id: string;
        userId: string;
        category: string;
      }>("shop_lookup_otps")
      .findOneAndUpdate(
        {
          id: parsed.data.challengeId,
          requestedBy: actor.id,
          otpHash,
          usedAt: null,
          expiresAt: { $gt: now }
        },
        { $set: { usedAt: now } },
        { returnDocument: "before" }
      );

    if (!challenge) {
      throw new AppError(
        ERROR_CODES.NOT_FOUND_OR_DENIED,
        "Invalid or expired OTP. Ask the customer for a fresh code.",
        404
      );
    }

    const ownerships = await db
      .collection<{ deviceId: string }>("device_ownerships")
      .find({ ownerId: challenge.userId, endedAt: null })
      .toArray();
    const ownedIds = ownerships.map((o) => o.deviceId);

    const deviceFilter: Record<string, unknown> = { id: { $in: ownedIds } };
    if (challenge.category && challenge.category !== "all") {
      deviceFilter.category = challenge.category;
    }

    const devices =
      ownedIds.length > 0
        ? await db
            .collection<{
              id: string;
              fixspinId: string;
              category: string;
              brand: string;
              model: string;
              status: string;
            }>("devices")
            .find(deviceFilter)
            .sort({ createdAt: -1 })
            .toArray()
        : [];

    const granteeType = parsed.data.grantTarget === "business" ? "business" : "user";
    const granteeId = granteeType === "business" ? parsed.data.businessId! : actor.id;
    const expiresAt = new Date(now.getTime() + 24 * 3600_000);

    const results: Array<{
      id: string;
      fixspinId: string;
      category: string;
      brand: string;
      model: string;
      status: string;
      grantId: string;
    }> = [];

    for (const dev of devices) {
      const grantId = randomUUID();
      await db.collection("access_grants").insertOne({
        _id: grantId as unknown as never,
        id: grantId,
        deviceId: dev.id,
        grantedBy: challenge.userId,
        granteeType,
        granteeId,
        scope: ["view_passport", "view_repairs", "create_repair"],
        expiresAt,
        revokedAt: null,
        revokedBy: null,
        createdAt: now
      });

      await writeAuditLog(db, {
        actorId: actor.id,
        actorRole: actor.role,
        action: "access_grant.otp_redeemed",
        targetType: "device",
        targetId: dev.id,
        requestId,
        metadata: { grantee_type: granteeType, grantee_id: granteeId }
      });

      results.push({
        id: dev.id,
        fixspinId: dev.fixspinId,
        category: dev.category,
        brand: dev.brand,
        model: dev.model,
        status: dev.status,
        grantId
      });
    }

    return NextResponse.json(
      { devices: results },
      { headers: { "x-request-id": requestId } }
    );
  } catch (err) {
    return toErrorResponse(err, requestId);
  }
}
