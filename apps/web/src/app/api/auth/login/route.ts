import { NextResponse } from "next/server";
import { z } from "zod";
import { AppError, ERROR_CODES } from "@fixspin/shared";
import {
  getClientIp,
  getRequestId,
  toErrorResponse
} from "@/lib/request-context";
import { getServerSecrets, isMongoConfigured } from "@/lib/env";
import { getDb } from "@/lib/db/mongo";
import { enforceRateLimit } from "@/lib/rate-limit";
import { verifyHumanCaptchaChallenge } from "@/lib/captcha";
import { hashPhoneNumber, normalizePhoneNumber } from "@/lib/phone";
import {
  createUserSession,
  setSessionCookie,
  verifyPassword,
  type UserDoc
} from "@/lib/auth/session";

const LoginSchema = z
  .object({
    identifier: z.string().trim().min(3).max(254).optional(),
    email: z.string().trim().min(3).max(254).optional(),
    password: z.string().min(1, "Password is required").max(128),
    mode: z.enum(["person", "shop"]).default("person"),
    challengeToken: z.string().min(1),
    answer: z.string().min(1)
  })
  .refine((d) => Boolean(d.identifier || d.email), {
    message: "Enter your mobile number or email address."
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
      key: `auth:login:${getClientIp(req)}`,
      limit: 20,
      windowSeconds: 300
    });

    const body = await req.json().catch(() => null);
    const parsed = LoginSchema.safeParse(body);
    if (!parsed.success) {
      throw new AppError(
        ERROR_CODES.VALIDATION_ERROR,
        parsed.error.issues[0]?.message ?? "Enter your mobile number or email, password, and human check answer.",
        400
      );
    }
    const input = parsed.data;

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

    const db = await getDb();
    const rawLogin = (input.identifier ?? input.email ?? "").trim();
    let user: UserDoc | null = null;

    if (rawLogin.includes("@")) {
      user = await db.collection<UserDoc>("users").findOne({
        emailNormalized: rawLogin.toLowerCase(),
        isAnonymized: { $ne: true }
      });
    } else {
      const normalizedPhone = normalizePhoneNumber(rawLogin);
      const hmacKeyHex = getServerSecrets().hmacKeyHex;
      if (normalizedPhone && hmacKeyHex) {
        const phoneHash = hashPhoneNumber(normalizedPhone, hmacKeyHex);
        user = await db.collection<UserDoc>("users").findOne({
          phoneHash,
          isAnonymized: { $ne: true }
        });
      }
    }

    if (!user || !verifyPassword(input.password, user.passwordHash)) {
      throw new AppError(
        ERROR_CODES.UNAUTHORIZED,
        "Invalid mobile number/email or password.",
        401
      );
    }

    if (input.mode === "shop") {
      const hasShopRole = user.role === "shop_admin" || user.role === "technician";
      const activeMembership = await db
        .collection("business_members")
        .findOne({ userId: user.id, status: "active" });

      if (!hasShopRole && !activeMembership) {
        throw new AppError(
          ERROR_CODES.FORBIDDEN,
          "This account doesn't have shop access. Choose Person or create a shop account.",
          403
        );
      }
    }

    const session = await createUserSession(db, user.id);
    await setSessionCookie(session.token, session.expiresAt);

    return NextResponse.json(
      {
        userId: user.id,
        role: user.role,
        token: session.token,
        redirectTo: input.mode === "shop" ? "/shop" : "/dashboard"
      },
      { headers: { "x-request-id": requestId } }
    );
  } catch (err) {
    return toErrorResponse(err, requestId);
  }
}
