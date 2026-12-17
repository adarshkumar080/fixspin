import { randomUUID } from "node:crypto";
import type { Db } from "mongodb";
import {
  AppError,
  CreateAccessCodeInputSchema,
  ERROR_CODES,
  LookupDeviceInputSchema,
  validateFixSpinId,
  type AccessScope,
  type UserRole
} from "@fixspin/shared";
import { generateAccessCode, hashAccessCode } from "@fixspin/shared/crypto";
import { requireCryptoConfig } from "@/lib/env";
import { runInMongoTransaction } from "@/lib/db/mongo";
import { writeAuditLog } from "@/lib/db/audit";
import { isActiveBusinessMember, isCurrentDeviceOwner } from "@/lib/db/permissions";

export async function issueAccessCode(args: {
  db: Db;
  actorId: string;
  actorRole: UserRole;
  rawInput: unknown;
  requestId: string;
}): Promise<{ id: string; code: string; expiresAt: string; scope: string[] }> {
  const parsed = CreateAccessCodeInputSchema.safeParse(args.rawInput);
  if (!parsed.success) {
    throw new AppError(
      ERROR_CODES.VALIDATION_ERROR,
      parsed.error.issues[0]?.message ?? "Invalid access code request.",
      400
    );
  }
  const input = parsed.data;
  const cryptoCfg = requireCryptoConfig();

  if (!(await isCurrentDeviceOwner(args.db, input.deviceId, args.actorId))) {
    throw new AppError(ERROR_CODES.NOT_FOUND_OR_DENIED, "Not found or access not granted.", 404);
  }

  const code = generateAccessCode();
  const codeHash = hashAccessCode(code, cryptoCfg.hmacKeyHex);
  const now = new Date();
  const expiresAt = new Date(now.getTime() + input.expiresInMinutes * 60_000);
  const id = randomUUID();

  await args.db.collection("access_codes").insertOne({
    _id: id as unknown as never,
    id,
    deviceId: input.deviceId,
    issuedBy: args.actorId,
    codeHash,
    intendedScope: input.scope,
    expiresAt,
    usedAt: null,
    usedBy: null,
    revokedAt: null,
    createdAt: now
  });

  await writeAuditLog(args.db, {
    actorId: args.actorId,
    actorRole: args.actorRole,
    action: "access_code.issued",
    targetType: "device",
    targetId: input.deviceId,
    requestId: args.requestId,
    metadata: { scope: input.scope, expires_at: expiresAt.toISOString() }
  });

  return {
    id,
    code,
    expiresAt: expiresAt.toISOString(),
    scope: input.scope
  };
}

export interface LookupTxPort {
  redeemAccessCodeTx(params: {
    actorId: string;
    fixspinId: string;
    codeHash: string;
    granteeType: "user" | "business";
    granteeId: string;
    grantHours: number;
    requestId: string;
  }): Promise<string>;
}

export async function lookupDeviceWithAccessCode(args: {
  txPort: LookupTxPort;
  actorId: string;
  rawInput: unknown;
  requestId: string;
}): Promise<{ grantId: string; fixspinId: string }> {
  const parsed = LookupDeviceInputSchema.safeParse(args.rawInput);
  if (!parsed.success) {
    throw new AppError(ERROR_CODES.NOT_FOUND_OR_DENIED, "Not found or access not granted.", 404);
  }

  const input = parsed.data;
  const idCheck = validateFixSpinId(input.fixspinId);
  if (!idCheck.valid || !idCheck.normalized) {
    throw new AppError(ERROR_CODES.NOT_FOUND_OR_DENIED, "Not found or access not granted.", 404);
  }

  if (input.grantTarget === "business" && !input.businessId) {
    throw new AppError(ERROR_CODES.NOT_FOUND_OR_DENIED, "Not found or access not granted.", 404);
  }

  const cryptoCfg = requireCryptoConfig();
  const codeHash = hashAccessCode(input.accessCode, cryptoCfg.hmacKeyHex);
  const granteeType = input.grantTarget === "business" ? "business" : "user";
  const granteeId = granteeType === "business" ? input.businessId! : args.actorId;

  try {
    const grantId = await args.txPort.redeemAccessCodeTx({
      actorId: args.actorId,
      fixspinId: idCheck.normalized,
      codeHash,
      granteeType,
      granteeId,
      grantHours: 24,
      requestId: args.requestId
    });
    return { grantId, fixspinId: idCheck.normalized };
  } catch {
    throw new AppError(ERROR_CODES.NOT_FOUND_OR_DENIED, "Not found or access not granted.", 404);
  }
}

export async function lookupDeviceInMongo(args: {
  db: Db;
  actorId: string;
  rawInput: unknown;
  requestId: string;
}) {
  return lookupDeviceWithAccessCode({
    actorId: args.actorId,
    rawInput: args.rawInput,
    requestId: args.requestId,
    txPort: {
      async redeemAccessCodeTx(params) {
        return runInMongoTransaction(async (txDb, session) => {
          const opts = session ? { session } : undefined;
          const actor = await txDb
            .collection<{ role: UserRole }>("users")
            .findOne({ id: params.actorId }, opts);
          if (!actor || !["technician", "shop_admin", "platform_admin"].includes(actor.role)) {
            throw new Error("NOT_FOUND_OR_DENIED");
          }

          if (params.granteeType === "user" && params.granteeId !== params.actorId) {
            throw new Error("NOT_FOUND_OR_DENIED");
          }

          if (
            params.granteeType === "business" &&
            !(await isActiveBusinessMember(txDb, params.granteeId, params.actorId))
          ) {
            throw new Error("NOT_FOUND_OR_DENIED");
          }

          const device = await txDb
            .collection<{ id: string }>("devices")
            .findOne({ fixspinId: params.fixspinId }, opts);
          if (!device) {
            throw new Error("NOT_FOUND_OR_DENIED");
          }

          const now = new Date();
          const codeDoc = await txDb
            .collection<{
              id: string;
              issuedBy: string;
              intendedScope: AccessScope[];
            }>("access_codes")
            .findOneAndUpdate(
              {
                deviceId: device.id,
                codeHash: params.codeHash,
                revokedAt: null,
                usedAt: null,
                expiresAt: { $gt: now }
              },
              {
                $set: { usedAt: now, usedBy: params.actorId }
              },
              { sort: { createdAt: -1 }, returnDocument: "before", ...(session ? { session } : {}) }
            );

          if (!codeDoc) {
            throw new Error("NOT_FOUND_OR_DENIED");
          }

          if (!(await isCurrentDeviceOwner(txDb, device.id, codeDoc.issuedBy))) {
            throw new Error("NOT_FOUND_OR_DENIED");
          }

          const grantId = randomUUID();
          const hours = Math.max(1, Math.min(params.grantHours, 168));
          const expiresAt = new Date(now.getTime() + hours * 3600_000);

          await txDb.collection("access_grants").insertOne(
            {
              _id: grantId as unknown as never,
              id: grantId,
              deviceId: device.id,
              grantedBy: codeDoc.issuedBy,
              granteeType: params.granteeType,
              granteeId: params.granteeId,
              scope: codeDoc.intendedScope,
              expiresAt,
              revokedAt: null,
              revokedBy: null,
              createdAt: now
            },
            opts
          );

          await writeAuditLog(
            txDb,
            {
              actorId: params.actorId,
              actorRole: actor.role,
              action: "grant.issued_via_code",
              targetType: "access_grant",
              targetId: grantId,
              requestId: params.requestId,
              metadata: {
                device_id: device.id,
                grantee_type: params.granteeType,
                grantee_id: params.granteeId,
                scope: codeDoc.intendedScope
              }
            },
            session
          );

          return grantId;
        });
      }
    }
  });
}

export async function revokeAccessGrant(args: {
  db: Db;
  actorId: string;
  actorRole: UserRole;
  grantId: string;
  requestId: string;
}): Promise<{ grantId: string; revokedAt: string }> {
  const existing = await args.db
    .collection<{ id: string; deviceId: string; revokedAt: Date | null }>("access_grants")
    .findOne({ id: args.grantId, revokedAt: null });

  if (!existing) {
    throw new AppError(ERROR_CODES.NOT_FOUND_OR_DENIED, "Not found or access not granted.", 404);
  }

  const isOwner = await isCurrentDeviceOwner(args.db, existing.deviceId, args.actorId);
  if (!isOwner && args.actorRole !== "platform_admin") {
    throw new AppError(ERROR_CODES.NOT_FOUND_OR_DENIED, "Not found or access not granted.", 404);
  }

  const now = new Date();
  await args.db.collection("access_grants").updateOne(
    { id: args.grantId, revokedAt: null },
    { $set: { revokedAt: now, revokedBy: args.actorId } }
  );

  await writeAuditLog(args.db, {
    actorId: args.actorId,
    actorRole: args.actorRole,
    action: "grant.revoked",
    targetType: "access_grant",
    targetId: existing.id,
    requestId: args.requestId,
    metadata: { device_id: existing.deviceId }
  });

  return {
    grantId: existing.id,
    revokedAt: now.toISOString()
  };
}
