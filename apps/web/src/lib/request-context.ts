import { randomUUID } from "node:crypto";
import { NextResponse } from "next/server";
import type { Db } from "mongodb";
import { AppError, ERROR_CODES, isAppError } from "@fixspin/shared";
import type { UserRole } from "@fixspin/shared";
import { isMongoConfigured } from "@/lib/env";
import { getDb } from "@/lib/db/mongo";
import { extractSessionToken, getUserFromSessionToken } from "@/lib/auth/session";

export function getRequestId(req?: Request): string {
  const hdr = req?.headers.get("x-request-id")?.trim();
  return hdr && hdr.length <= 64 ? hdr : randomUUID();
}

export function getClientIp(req: Request): string {
  const fwd = req.headers.get("x-forwarded-for");
  if (fwd) {
    const first = fwd.split(",")[0]?.trim();
    if (first) return first;
  }
  return req.headers.get("x-real-ip")?.trim() || "127.0.0.1";
}

export interface AuthenticatedActor {
  id: string;
  email: string;
  role: UserRole;
  displayName: string;
  preferredLocale: string;
  preferredTimeZone: string;
}

export async function getOptionalAuthenticatedActor(req?: Request): Promise<{
  actor: AuthenticatedActor | null;
  db: Db | null;
}> {
  if (!isMongoConfigured()) {
    return { actor: null, db: null };
  }
  try {
    const db = await getDb();
    const token = await extractSessionToken(req);
    const user = await getUserFromSessionToken(db, token);
    if (!user) {
      return { actor: null, db };
    }
    return {
      actor: {
        id: user.id,
        email: user.email,
        role: user.role,
        displayName: user.displayName,
        preferredLocale: user.preferredLocale || "en-IN",
        preferredTimeZone: user.preferredTimezone || "Asia/Kolkata"
      },
      db
    };
  } catch {
    return { actor: null, db: null };
  }
}

export async function requireAuthenticatedActor(req?: Request): Promise<{
  actor: AuthenticatedActor;
  db: Db;
}> {
  if (!isMongoConfigured()) {
    throw new AppError(
      ERROR_CODES.SETUP_REQUIRED,
      "MongoDB connection string (MONGODB_URI) is not configured.",
      503
    );
  }

  const db = await getDb();
  const token = await extractSessionToken(req);
  const user = await getUserFromSessionToken(db, token);
  if (!user) {
    throw new AppError(ERROR_CODES.UNAUTHORIZED, "Authentication required.", 401);
  }

  return {
    actor: {
      id: user.id,
      email: user.email,
      role: user.role,
      displayName: user.displayName,
      preferredLocale: user.preferredLocale || "en-IN",
      preferredTimeZone: user.preferredTimezone || "Asia/Kolkata"
    },
    db
  };
}

export function toErrorResponse(err: unknown, requestId: string): NextResponse {
  if (isAppError(err)) {
    return NextResponse.json(
      {
        error: {
          code: err.code,
          message: err.message,
          requestId,
          ...(err.details ? { details: err.details } : {})
        }
      },
      { status: err.status, headers: { "x-request-id": requestId } }
    );
  }

  console.error(`[FixSpin] Unhandled error requestId=${requestId}`, {
    name: err instanceof Error ? err.name : "UnknownError"
  });

  return NextResponse.json(
    {
      error: {
        code: ERROR_CODES.INTERNAL_ERROR,
        message: "An unexpected error occurred. Please try again.",
        requestId
      }
    },
    { status: 500, headers: { "x-request-id": requestId } }
  );
}
