import { createHash, randomBytes } from "node:crypto";
import { NextResponse } from "next/server";
import { z } from "zod";
import { AppError, ERROR_CODES } from "@fixspin/shared";
import {
  getClientIp,
  getOptionalAuthenticatedActor,
  getRequestId,
  toErrorResponse
} from "@/lib/request-context";
import { getPublicConfig, isMongoConfigured } from "@/lib/env";
import { getDb } from "@/lib/db/mongo";
import { enforceRateLimit } from "@/lib/rate-limit";
import { verifyHumanCaptchaChallenge } from "@/lib/captcha";
import { hashPassword, type UserDoc } from "@/lib/auth/session";
import { writeAuditLog } from "@/lib/db/audit";

const RequestResetSchema = z.object({
  action: z.literal("request"),
  email: z.string().trim().email().max(254),
  challengeToken: z.string().min(1),
  answer: z.string().min(1)
});

const CompleteResetSchema = z.object({
  action: z.literal("complete"),
  token: z.string().min(10).optional(),
  password: z.string().min(8, "Password must be at least 8 characters").max(128)
});

const BodySchema = z.discriminatedUnion("action", [RequestResetSchema, CompleteResetSchema]);

export async function POST(req: Request) {
  const requestId = getRequestId(req);
  try {
    if (!isMongoConfigured()) {
      throw new AppError(
        ERROR_CODES.SETUP_REQUIRED,
        "MongoDB connection string (MONGODB_URI) is not configured.",
        503
      );
    }

    await enforceRateLimit({
      key: `auth:reset:${getClientIp(req)}`,
      limit: 10,
      windowSeconds: 300
    });

    const parsed = BodySchema.safeParse(await req.json().catch(() => null));
    if (!parsed.success) {
      throw new AppError(
        ERROR_CODES.VALIDATION_ERROR,
        parsed.error.issues[0]?.message ?? "Invalid password reset request.",
        400
      );
    }

    const db = await getDb();

    if (parsed.data.action === "request") {
      const captchaRes = verifyHumanCaptchaChallenge({
        challengeToken: parsed.data.challengeToken,
        answer: parsed.data.answer
      });
      if (!captchaRes.ok) {
        throw new AppError(
          ERROR_CODES.VALIDATION_ERROR,
          captchaRes.reason ?? "Human verification failed.",
          400
        );
      }

      const emailNormalized = parsed.data.email.trim().toLowerCase();
      const user = await db
        .collection<UserDoc>("users")
        .findOne({ emailNormalized, isAnonymized: { $ne: true } });

      if (user) {
        const rawToken = randomBytes(32).toString("hex");
        const tokenHash = createHash("sha256").update(rawToken).digest("hex");
        const expiresAt = new Date(Date.now() + 20 * 60_000);
        await db.collection("password_resets").insertOne({
          userId: user.id,
          tokenHash,
          expiresAt,
          usedAt: null,
          createdAt: new Date()
        });

        await writeAuditLog(db, {
          actorId: user.id,
          actorRole: user.role,
          action: "account.password_reset_requested",
          targetType: "profile",
          targetId: user.id,
          requestId,
          metadata: { app_url: getPublicConfig().appUrl }
        });
      }

      return NextResponse.json(
        {
          sent: true,
          message: "If an account exists for that email, a password reset link is on its way."
        },
        { headers: { "x-request-id": requestId } }
      );
    }

    // action === "complete"
    const passwordHash = hashPassword(parsed.data.password);
    if (parsed.data.token) {
      const tokenHash = createHash("sha256").update(parsed.data.token.trim()).digest("hex");
      const resetDoc = await db
        .collection<{ userId: string }>("password_resets")
        .findOneAndUpdate(
          { tokenHash, usedAt: null, expiresAt: { $gt: new Date() } },
          { $set: { usedAt: new Date() } },
          { returnDocument: "before" }
        );

      if (!resetDoc) {
        throw new AppError(
          ERROR_CODES.NOT_FOUND_OR_DENIED,
          "Reset token is invalid or expired.",
          400
        );
      }

      await db
        .collection("users")
        .updateOne({ id: resetDoc.userId }, { $set: { passwordHash, updatedAt: new Date() } });
      await db.collection("sessions").deleteMany({ userId: resetDoc.userId });
      return NextResponse.json({ updated: true }, { headers: { "x-request-id": requestId } });
    }

    const { actor } = await getOptionalAuthenticatedActor(req);
    if (!actor) {
      throw new AppError(
        ERROR_CODES.UNAUTHORIZED,
        "Provide a valid reset token or sign in to update your password.",
        401
      );
    }

    await db
      .collection("users")
      .updateOne({ id: actor.id }, { $set: { passwordHash, updatedAt: new Date() } });
    return NextResponse.json({ updated: true }, { headers: { "x-request-id": requestId } });
  } catch (err) {
    return toErrorResponse(err, requestId);
  }
}
