import { createHash } from "node:crypto";
import type { Db } from "mongodb";
import { AppError, ERROR_CODES } from "@fixspin/shared";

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

export function createMongoIdempotencyStore(db: Db): IdempotencyStore {
  return {
    async get(actorId, endpoint, key) {
      const doc = await db.collection<{
        requestHash: string;
        statusCode: number;
        responseBody: Record<string, unknown>;
      }>("idempotency_keys").findOne({ actorId, endpoint, key });

      if (!doc) return null;
      return {
        requestHash: doc.requestHash,
        statusCode: doc.statusCode,
        responseBody: doc.responseBody
      };
    },
    async save(actorId, endpoint, key, record) {
      await db.collection("idempotency_keys").updateOne(
        { actorId, endpoint, key },
        {
          $set: {
            actorId,
            endpoint,
            key,
            requestHash: record.requestHash,
            statusCode: record.statusCode,
            responseBody: record.responseBody,
            createdAt: new Date()
          }
        },
        { upsert: true }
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
