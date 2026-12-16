import { AppError, ERROR_CODES } from "@fixspin/shared";
import { getPublicConfig, getServerSecrets } from "@/lib/env";
import { getSupabaseAdminClient } from "@/lib/supabase/admin";

export interface RateLimitResult {
  allowed: boolean;
  remaining: number;
  resetAtIso: string;
  backend: "upstash" | "supabase-db" | "memory-dev";
}

interface MemoryBucket {
  count: number;
  resetAtMs: number;
}

const devMemoryBuckets = new Map<string, MemoryBucket>();

/**
 * Rate limiter adapter (§4):
 * 1) Upstash Redis REST API if configured
 * 2) Supabase Postgres `check_rate_limit_db` RPC if Supabase service-role is configured
 * 3) Conservative in-memory limiter for local dev only (documented not production-safe).
 */
export async function checkRateLimit(args: {
  key: string;
  limit: number;
  windowSeconds: number;
}): Promise<RateLimitResult> {
  const { upstashUrl, upstashToken, serviceRoleKey } = getServerSecrets();
  const publicCfg = getPublicConfig();
  const now = Date.now();

  if (upstashUrl && upstashToken) {
    try {
      const incrUrl = `${upstashUrl.replace(/\/$/, "")}/incr/${encodeURIComponent(args.key)}`;
      const res = await fetch(incrUrl, {
        method: "POST",
        headers: { Authorization: `Bearer ${upstashToken}` },
        cache: "no-store"
      });
      if (res.ok) {
        const body = (await res.json()) as { result: number };
        const count = Number(body.result ?? 1);
        if (count === 1) {
          const expireUrl = `${upstashUrl.replace(/\/$/, "")}/expire/${encodeURIComponent(args.key)}/${args.windowSeconds}`;
          await fetch(expireUrl, {
            method: "POST",
            headers: { Authorization: `Bearer ${upstashToken}` },
            cache: "no-store"
          });
        }
        const allowed = count <= args.limit;
        return {
          allowed,
          remaining: Math.max(0, args.limit - count),
          resetAtIso: new Date(now + args.windowSeconds * 1000).toISOString(),
          backend: "upstash"
        };
      }
    } catch {
      // Fall through to DB-backed limiter
    }
  }

  if (publicCfg.configured && serviceRoleKey) {
    try {
      const admin = getSupabaseAdminClient();
      const { data, error } = await admin.rpc("check_rate_limit_db", {
        p_bucket_key: args.key,
        p_limit: args.limit,
        p_window_seconds: args.windowSeconds
      });
      if (!error && data && typeof data === "object") {
        const row = data as { allowed: boolean; remaining: number; resetAtIso: string };
        return {
          allowed: Boolean(row.allowed),
          remaining: Number(row.remaining ?? 0),
          resetAtIso: String(row.resetAtIso ?? new Date(now + args.windowSeconds * 1000).toISOString()),
          backend: "supabase-db"
        };
      }
    } catch {
      // Fall through to local dev memory limiter
    }
  }

  const existing = devMemoryBuckets.get(args.key);
  if (!existing || existing.resetAtMs <= now) {
    const resetAtMs = now + args.windowSeconds * 1000;
    devMemoryBuckets.set(args.key, { count: 1, resetAtMs });
    return {
      allowed: true,
      remaining: Math.max(0, args.limit - 1),
      resetAtIso: new Date(resetAtMs).toISOString(),
      backend: "memory-dev"
    };
  }

  existing.count += 1;
  return {
    allowed: existing.count <= args.limit,
    remaining: Math.max(0, args.limit - existing.count),
    resetAtIso: new Date(existing.resetAtMs).toISOString(),
    backend: "memory-dev"
  };
}

export async function enforceRateLimit(args: {
  key: string;
  limit: number;
  windowSeconds: number;
}): Promise<void> {
  const res = await checkRateLimit(args);
  if (!res.allowed) {
    throw new AppError(
      ERROR_CODES.RATE_LIMITED,
      "Too many attempts. Please wait a moment and try again.",
      429,
      { resetAt: res.resetAtIso }
    );
  }
}

export function clearDevRateLimitBuckets(): void {
  devMemoryBuckets.clear();
}
