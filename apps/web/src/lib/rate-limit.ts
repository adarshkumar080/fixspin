import { AppError, ERROR_CODES } from "@fixspin/shared";
import { getServerSecrets, isMongoConfigured } from "@/lib/env";
import { getDb } from "@/lib/db/mongo";

export interface RateLimitResult {
  allowed: boolean;
  remaining: number;
  resetAtIso: string;
  backend: "upstash" | "mongodb" | "memory-dev";
}

interface MemoryBucket {
  count: number;
  resetAtMs: number;
}

const devMemoryBuckets = new Map<string, MemoryBucket>();

/**
 * Rate limiter adapter:
 * 1) Upstash Redis REST API if configured
 * 2) MongoDB `rate_limits` collection
 * 3) Conservative in-memory limiter for local dev/tests only
 */
export async function checkRateLimit(args: {
  key: string;
  limit: number;
  windowSeconds: number;
}): Promise<RateLimitResult> {
  const { upstashUrl, upstashToken } = getServerSecrets();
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
        return {
          allowed: count <= args.limit,
          remaining: Math.max(0, args.limit - count),
          resetAtIso: new Date(now + args.windowSeconds * 1000).toISOString(),
          backend: "upstash"
        };
      }
    } catch {
      // Fall through to MongoDB limiter
    }
  }

  if (isMongoConfigured()) {
    try {
      const db = await getDb();
      const nowDate = new Date(now);
      const nextReset = new Date(now + Math.max(1, args.windowSeconds) * 1000);
      const col = db.collection<{ bucketKey: string; count: number; windowResetAt: Date }>(
        "rate_limits"
      );

      // Reset expired bucket atomically if needed, then increment
      await col.updateOne(
        { bucketKey: args.key, windowResetAt: { $lte: nowDate } },
        { $set: { count: 0, windowResetAt: nextReset } }
      );

      const updated = await col.findOneAndUpdate(
        { bucketKey: args.key },
        {
          $inc: { count: 1 },
          $setOnInsert: { windowResetAt: nextReset }
        },
        { upsert: true, returnDocument: "after" }
      );

      const count = updated?.count ?? 1;
      const resetAt = updated?.windowResetAt ?? nextReset;
      return {
        allowed: count <= args.limit,
        remaining: Math.max(0, args.limit - count),
        resetAtIso: resetAt.toISOString(),
        backend: "mongodb"
      };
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
