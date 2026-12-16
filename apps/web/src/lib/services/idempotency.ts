import { createHash } from "node:crypto";
import { AppError, ERROR_CODES } from "@fixspin/shared";
import type { SupabaseClient } from "@supabase/supabase-js";

export function hashRequestPayload(payload: unknown): string {
  return createHash("sha256").update(JSON.stringify(payload ?? {})).digest("hex");
}

export interface IdempotencyRecord {
  requestHash: string;
  statusCode: number;
  responseBody: Record<string, unknown>;
}

export interface IdempotencyStore {
  get(actorId: string, endpoint: string, key: string): Promise<IdempotencyRecord | null>;
  save(
    actorId: string,
    endpoint: string,
    key: string,
    record: IdempotencyRecord
  ): Promise<void>;
}

export function createSupabaseIdempotencyStore(admin: SupabaseClient): IdempotencyStore {
  return {
    async get(actorId, endpoint, key) {
      const { data } = await admin
        .from("idempotency_keys")
        .select("request_hash, status_code, response_body")
        .eq("actor_id", actorId)
        .eq("endpoint", endpoint)
        .eq("key", key)
        .maybeSingle();

      if (!data) return null;
      return {
        requestHash: data.request_hash as string,
        statusCode: data.status_code as number,
        responseBody: data.response_body as Record<string, unknown>
      };
    },
    async save(actorId, endpoint, key, record) {
      await admin.from("idempotency_keys").upsert(
        {
          actor_id: actorId,
          endpoint,
          key,
          request_hash: record.requestHash,
          status_code: record.statusCode,
          response_body: record.responseBody
        },
        { onConflict: "actor_id,endpoint,key" }
      );
    }
  };
}

export async function withIdempotency<T extends Record<string, unknown>>(args: {
  store: IdempotencyStore;
  actorId: string;
  endpoint: string;
  idempotencyKey: string | null;
  payload: unknown;
  execute: () => Promise<{ statusCode: number; body: T }>;
}): Promise<{ statusCode: number; body: T; replayed: boolean }> {
  const key = args.idempotencyKey?.trim();
  if (!key) {
    const res = await args.execute();
    return { ...res, replayed: false };
  }

  const requestHash = hashRequestPayload(args.payload);
  const existing = await args.store.get(args.actorId, args.endpoint, key);
  if (existing) {
    if (existing.requestHash !== requestHash) {
      throw new AppError(
        ERROR_CODES.CONFLICT,
        "Idempotency-Key was already used with a different request payload.",
        409
      );
    }
    return {
      statusCode: existing.statusCode,
      body: existing.responseBody as T,
      replayed: true
    };
  }

  const res = await args.execute();
  await args.store.save(args.actorId, args.endpoint, key, {
    requestHash,
    statusCode: res.statusCode,
    responseBody: res.body
  });
  return { ...res, replayed: false };
}
