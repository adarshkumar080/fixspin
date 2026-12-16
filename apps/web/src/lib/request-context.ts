import { randomUUID } from "node:crypto";
import { NextResponse } from "next/server";
import { AppError, ERROR_CODES, isAppError } from "@fixspin/shared";
import type { UserRole } from "@fixspin/shared";
import { getSupabaseServerClient } from "@/lib/supabase/server";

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
  role: UserRole;
  displayName: string;
  preferredLocale: string;
  preferredTimeZone: string;
}

export async function requireAuthenticatedActor(): Promise<{
  actor: AuthenticatedActor;
  supabase: NonNullable<Awaited<ReturnType<typeof getSupabaseServerClient>>>;
}> {
  const supabase = await getSupabaseServerClient();
  if (!supabase) {
    throw new AppError(
      ERROR_CODES.SETUP_REQUIRED,
      "Supabase environment variables are not configured.",
      503
    );
  }

  const {
    data: { user },
    error: authError
  } = await supabase.auth.getUser();

  if (authError || !user) {
    throw new AppError(ERROR_CODES.UNAUTHORIZED, "Authentication required.", 401);
  }

  const { data: profile, error: profileError } = await supabase
    .from("profiles")
    .select("id, role, display_name, preferred_locale, preferred_timezone")
    .eq("id", user.id)
    .single();

  if (profileError || !profile) {
    throw new AppError(ERROR_CODES.FORBIDDEN, "User profile is unavailable.", 403);
  }

  return {
    actor: {
      id: profile.id as string,
      role: profile.role as UserRole,
      displayName: profile.display_name as string,
      preferredLocale: (profile.preferred_locale as string) || "en-IN",
      preferredTimeZone: (profile.preferred_timezone as string) || "Asia/Kolkata"
    },
    supabase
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
