import { randomUUID } from "node:crypto";
import { NextResponse } from "next/server";
import { z } from "zod";
import { AppError, ERROR_CODES } from "@fixspin/shared";
import {
  getClientIp,
  getRequestId,
  toErrorResponse
} from "@/lib/request-context";
import { getPublicConfig, getServerSecrets, isMongoConfigured } from "@/lib/env";
import { hashPhoneNumber, maskPhoneNumber, normalizePhoneNumber } from "@/lib/phone";
import { runInMongoTransaction } from "@/lib/db/mongo";
import { writeAuditLog } from "@/lib/db/audit";
import { enforceRateLimit } from "@/lib/rate-limit";
import { verifyHumanCaptchaChallenge } from "@/lib/captcha";
import {
  createUserSession,
  hashPassword,
  setSessionCookie
} from "@/lib/auth/session";

const SignupSchema = z.object({
  displayName: z.string().trim().min(2, "Name must be at least 2 characters").max(80),
  email: z.string().trim().email("Enter a valid email address").max(254),
  phone: z.string().trim().max(20).optional(),
  password: z.string().min(8, "Password must be at least 8 characters").max(128),
  accountType: z.enum(["person", "shop"]).default("person"),
  shopName: z.string().trim().max(120).optional(),
  shopCity: z.string().trim().max(120).optional(),
  challengeToken: z.string().min(1),
  answer: z.string().min(1)
});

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
      key: `auth:signup:${getClientIp(req)}`,
      limit: 15,
      windowSeconds: 300
    });

    const body = await req.json().catch(() => null);
    const parsed = SignupSchema.safeParse(body);
    if (!parsed.success) {
      throw new AppError(
        ERROR_CODES.VALIDATION_ERROR,
        parsed.error.issues[0]?.message ?? "Check your signup details and try again.",
        400
      );
    }
    const input = parsed.data;

    if (input.accountType === "shop" && (!input.shopName || input.shopName.trim().length < 2)) {
      throw new AppError(
        ERROR_CODES.VALIDATION_ERROR,
        "Shop name must be at least 2 characters.",
        400
      );
    }

    const captchaRes = verifyHumanCaptchaChallenge({
      challengeToken: input.challengeToken,
      answer: input.answer
    });
    if (!captchaRes.ok) {
      throw new AppError(
        ERROR_CODES.VALIDATION_ERROR,
        captchaRes.reason ?? "Human verification failed.",
        400
      );
    }

    const emailNormalized = input.email.trim().toLowerCase();
    const passwordHash = hashPassword(input.password);
    const cfg = getPublicConfig();

    const created = await runInMongoTransaction(async (txDb, session) => {
      const opts = session ? { session } : undefined;
      const existingUser = await txDb
        .collection("users")
        .findOne({ emailNormalized }, opts);
      if (existingUser) {
        throw new AppError(
          ERROR_CODES.CONFLICT,
          "An account with this email already exists. Try signing in instead.",
          409
        );
      }

      const backupCollision = await txDb
        .collection("profile_contact_emails")
        .findOne({ emailNormalized }, opts);
      if (backupCollision) {
        throw new AppError(
          ERROR_CODES.CONFLICT,
          "This email is already registered as a backup contact.",
          409
        );
      }

      const now = new Date();
      const userId = randomUUID();
      const role = input.accountType === "shop" ? "shop_admin" : "customer";
      const rawPhone = input.phone?.trim() ?? "";
      let normalizedPhone: string | null = null;
      if (rawPhone) {
        normalizedPhone = normalizePhoneNumber(rawPhone);
        if (!normalizedPhone) {
          throw new AppError(
            ERROR_CODES.VALIDATION_ERROR,
            "Enter a valid 10-digit mobile number.",
            400
          );
        }
      }
      const hmacKeyHex = getServerSecrets().hmacKeyHex;
      const phoneHash =
        normalizedPhone && hmacKeyHex ? hashPhoneNumber(normalizedPhone, hmacKeyHex) : null;
      const phoneMasked = normalizedPhone ? maskPhoneNumber(normalizedPhone) : null;

      if (phoneHash) {
        const phoneTaken = await txDb
          .collection("users")
          .findOne({ phoneHash, isAnonymized: { $ne: true } }, opts);
        if (phoneTaken) {
          throw new AppError(
            ERROR_CODES.CONFLICT,
            "An account with this mobile number already exists. Try signing in instead.",
            409
          );
        }
      }

      await txDb.collection("users").insertOne(
        {
          _id: userId as unknown as never,
          id: userId,
          email: emailNormalized,
          emailNormalized,
          passwordHash,
          role,
          displayName: input.displayName.trim(),
          phoneHash,
          phoneMasked,
          preferredLocale: cfg.locale,
          preferredTimezone: cfg.timeZone,
          isAnonymized: false,
          deletedAt: null,
          createdAt: now,
          updatedAt: now
        },
        opts
      );

      if (input.accountType === "shop" && input.shopName) {
        const businessId = randomUUID();
        await txDb.collection("businesses").insertOne(
          {
            _id: businessId as unknown as never,
            id: businessId,
            name: input.shopName.trim(),
            city: input.shopCity?.trim() || null,
            regionCode: cfg.region,
            status: "active",
            createdBy: userId,
            createdAt: now,
            updatedAt: now
          },
          opts
        );

        const memberId = randomUUID();
        await txDb.collection("business_members").insertOne(
          {
            _id: memberId as unknown as never,
            id: memberId,
            businessId,
            userId,
            memberRole: "shop_admin",
            status: "active",
            invitedBy: userId,
            approvedBy: userId,
            createdAt: now,
            updatedAt: now
          },
          opts
        );

        await writeAuditLog(
          txDb,
          {
            actorId: userId,
            actorRole: role,
            action: "business.created",
            targetType: "business",
            targetId: businessId,
            requestId,
            metadata: { name: input.shopName.trim(), onboarding: true }
          },
          session
        );
      }

      await writeAuditLog(
        txDb,
        {
          actorId: userId,
          actorRole: role,
          action: "account.registered",
          targetType: "profile",
          targetId: userId,
          requestId,
          metadata: { account_type: input.accountType }
        },
        session
      );

      const sess = await createUserSession(txDb, userId);
      return { userId, role, session: sess };
    });

    await setSessionCookie(created.session.token, created.session.expiresAt);

    return NextResponse.json(
      {
        userId: created.userId,
        role: created.role,
        token: created.session.token,
        redirectTo: input.accountType === "shop" ? "/shop" : "/dashboard"
      },
      { status: 201, headers: { "x-request-id": requestId } }
    );
  } catch (err) {
    return toErrorResponse(err, requestId);
  }
}
