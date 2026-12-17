import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { NextResponse } from "next/server";
import { z } from "zod";
import { AppError, ERROR_CODES } from "@fixspin/shared";
import { getPublicConfig, isMongoConfigured } from "@/lib/env";
import { getDb } from "@/lib/db/mongo";
import { sendBackupEmailVerification } from "@/lib/email";
import { enforceRateLimit } from "@/lib/rate-limit";
import {
  getClientIp,
  getRequestId,
  requireAuthenticatedActor,
  toErrorResponse
} from "@/lib/request-context";

const StartVerificationSchema = z.object({
  action: z.literal("start"),
  email: z.string().trim().email().max(254)
});

const VerifySchema = z.object({
  action: z.literal("verify"),
  token: z.string().regex(/^[a-f0-9]{64}$/)
});

const RequestSchema = z.discriminatedUnion("action", [StartVerificationSchema, VerifySchema]);

export async function POST(req: Request) {
  const requestId = getRequestId(req);
  try {
    const parsed = RequestSchema.safeParse(await req.json().catch(() => null));
    if (!parsed.success) {
      throw new AppError(
        ERROR_CODES.VALIDATION_ERROR,
        "Enter a valid email or verification link.",
        400
      );
    }

    if (!isMongoConfigured()) {
      throw new AppError(ERROR_CODES.SETUP_REQUIRED, "MongoDB is not configured.", 503);
    }

    if (parsed.data.action === "verify") {
      await enforceRateLimit({
        key: `secondary-email-verify:${getClientIp(req)}`,
        limit: 30,
        windowSeconds: 900
      });
      const db = await getDb();
      const tokenHash = createHash("sha256").update(parsed.data.token).digest("hex");
      const now = new Date();
      const contact = await db
        .collection<{ userId: string; verificationTokenHash: string | null }>(
          "profile_contact_emails"
        )
        .findOne({
          verificationTokenHash: tokenHash,
          verificationExpiresAt: { $gt: now },
          verifiedAt: null
        });

      const storedHash = contact?.verificationTokenHash;
      const expected = Buffer.from(tokenHash, "hex");
      const actual = Buffer.from(storedHash ?? "", "hex");
      if (!contact || actual.length !== expected.length || !timingSafeEqual(actual, expected)) {
        throw new AppError(
          ERROR_CODES.NOT_FOUND_OR_DENIED,
          "Verification link is invalid or expired.",
          400
        );
      }

      const res = await db.collection("profile_contact_emails").updateOne(
        { userId: contact.userId, verifiedAt: null },
        {
          $set: {
            verifiedAt: now,
            verificationTokenHash: null,
            verificationExpiresAt: null,
            updatedAt: now
          }
        }
      );

      if (res.matchedCount === 0) {
        throw new AppError(ERROR_CODES.INTERNAL_ERROR, "Unable to verify that email.", 500);
      }

      return NextResponse.json({ verified: true }, { headers: { "x-request-id": requestId } });
    }

    const { actor, db } = await requireAuthenticatedActor(req);
    await enforceRateLimit({
      key: `secondary-email:${actor.id}:${getClientIp(req)}`,
      limit: 5,
      windowSeconds: 900
    });

    const email = parsed.data.email.trim().toLowerCase();
    if (email === actor.email.toLowerCase()) {
      throw new AppError(
        ERROR_CODES.VALIDATION_ERROR,
        "Use an email address different from your sign-in email.",
        400
      );
    }

    const existingPrimary = await db
      .collection("users")
      .findOne({ emailNormalized: email, id: { $ne: actor.id } });
    if (existingPrimary) {
      throw new AppError(
        ERROR_CODES.CONFLICT,
        "That email is already used as a sign-in email.",
        409
      );
    }

    const currentContact = await db
      .collection<{ verifiedAt: Date | null }>("profile_contact_emails")
      .findOne({ userId: actor.id });
    if (currentContact?.verifiedAt) {
      throw new AppError(
        ERROR_CODES.CONFLICT,
        "Remove your existing backup email before adding another one.",
        409
      );
    }

    const token = randomBytes(32).toString("hex");
    const tokenHash = createHash("sha256").update(token).digest("hex");
    const expiresAt = new Date(Date.now() + 15 * 60 * 1000);
    const now = new Date();

    try {
      await db.collection("profile_contact_emails").updateOne(
        { userId: actor.id },
        {
          $set: {
            userId: actor.id,
            email,
            emailNormalized: email,
            verificationTokenHash: tokenHash,
            verificationExpiresAt: expiresAt,
            verifiedAt: null,
            updatedAt: now
          },
          $setOnInsert: { createdAt: now }
        },
        { upsert: true }
      );
    } catch {
      throw new AppError(
        ERROR_CODES.CONFLICT,
        "That email cannot be used as a backup contact.",
        409
      );
    }

    const verificationUrl = new URL("/settings/account", getPublicConfig().appUrl);
    verificationUrl.searchParams.set("verify", token);
    await sendBackupEmailVerification(email, verificationUrl.toString());

    return NextResponse.json({ sent: true }, { headers: { "x-request-id": requestId } });
  } catch (err) {
    return toErrorResponse(err, requestId);
  }
}

export async function DELETE(req: Request) {
  const requestId = getRequestId(req);
  try {
    const { actor, db } = await requireAuthenticatedActor(req);
    await enforceRateLimit({
      key: `secondary-email:${actor.id}:${getClientIp(req)}`,
      limit: 5,
      windowSeconds: 900
    });

    await db.collection("profile_contact_emails").deleteOne({ userId: actor.id });
    return NextResponse.json({ removed: true }, { headers: { "x-request-id": requestId } });
  } catch (err) {
    return toErrorResponse(err, requestId);
  }
}
