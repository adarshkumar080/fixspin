import { randomUUID } from "node:crypto";
import type { Db } from "mongodb";
import {
  AppError,
  ERROR_CODES,
  RegisterDeviceInputSchema,
  UpdateDeviceInputSchema,
  maskIdentifierLast4,
  validateFixSpinId,
  type RegisterDeviceInput,
  type UpdateDeviceInput,
  type UserRole
} from "@fixspin/shared";
import { encryptIdentifier, generateFixSpinId } from "@fixspin/shared/crypto";
import { getPublicConfig, requireCryptoConfig } from "@/lib/env";
import { runInMongoTransaction } from "@/lib/db/mongo";
import { writeAuditLog } from "@/lib/db/audit";
import { getActiveGrantsForUser, isCurrentDeviceOwner } from "@/lib/db/permissions";
import { createMongoIdempotencyStore, withIdempotency } from "@/lib/services/idempotency";

export interface MaskedIdentifierSummary {
  id: string;
  identifierType: string;
  maskedValue: string;
  keyVersion: string;
  createdAt: string;
}

export interface DevicePassportView {
  id: string;
  fixspinId: string;
  regionCode: string;
  category: string;
  brand: string;
  model: string;
  modelNumber: string | null;
  specs: Record<string, unknown>;
  status: string;
  verificationState: string;
  createdAt: string;
  updatedAt: string;
  accessMode: "owner" | "grant" | "platform_admin";
  grantScopes: string[];
  identifiers: MaskedIdentifierSummary[];
  ownershipStartedAt: string | null;
}

export interface DeviceListItem {
  id: string;
  fixspinId: string;
  category: string;
  brand: string;
  model: string;
  status: string;
  verificationState: string;
  createdAt: string;
}

export interface DeviceTxPort {
  registerDeviceTx(params: {
    actorId: string;
    fixspinId: string;
    regionCode: string;
    category: string;
    brand: string;
    model: string;
    modelNumber: string | null;
    specs: Record<string, unknown>;
    encryptedIdentifiers: Array<{
      identifierType: string;
      ciphertext: string;
      iv: string;
      authTag: string;
      keyVersion: string;
      hmacSha256: string;
      last4: string;
    }>;
    requestId: string;
  }): Promise<string>;
}

export async function registerDeviceWithRetry(args: {
  txPort: DeviceTxPort;
  actorId: string;
  actorRole: UserRole;
  rawInput: unknown;
  requestId: string;
  regionCode?: string;
  idGenerator?: (region: string) => string;
  maxAttempts?: number;
}): Promise<{ deviceId: string; fixspinId: string }> {
  if (args.actorRole !== "customer") {
    throw new AppError(
      ERROR_CODES.FORBIDDEN,
      "Only customer accounts may register new devices.",
      403
    );
  }

  const parsed = RegisterDeviceInputSchema.safeParse(args.rawInput);
  if (!parsed.success) {
    throw new AppError(
      ERROR_CODES.VALIDATION_ERROR,
      parsed.error.issues[0]?.message ?? "Invalid device details.",
      400
    );
  }

  const input: RegisterDeviceInput = parsed.data;
  const cryptoCfg = requireCryptoConfig();
  const region = (args.regionCode ?? getPublicConfig().region).toUpperCase();
  const genId = args.idGenerator ?? generateFixSpinId;
  const maxAttempts = args.maxAttempts ?? 5;

  const encryptedIdentifiers = (input.identifiers ?? []).map((item) => {
    const enc = encryptIdentifier(item.value, {
      encryptionKeyHex: cryptoCfg.encryptionKeyHex,
      keyVersion: cryptoCfg.encryptionKeyVersion,
      hmacKeyHex: cryptoCfg.hmacKeyHex
    });
    return {
      identifierType: item.identifierType,
      ciphertext: enc.ciphertext,
      iv: enc.iv,
      authTag: enc.authTag,
      keyVersion: enc.keyVersion,
      hmacSha256: enc.hmacSha256,
      last4: enc.last4
    };
  });

  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    const fixspinId = genId(region);
    try {
      const deviceId = await args.txPort.registerDeviceTx({
        actorId: args.actorId,
        fixspinId,
        regionCode: region,
        category: input.category,
        brand: input.brand,
        model: input.model,
        modelNumber: input.modelNumber ?? null,
        specs: input.specs ?? {},
        encryptedIdentifiers,
        requestId: args.requestId
      });
      return { deviceId, fixspinId };
    } catch (err) {
      const code =
        typeof err === "object" && err !== null && "code" in err
          ? String((err as { code: unknown }).code)
          : "";
      const message = err instanceof Error ? err.message : "";
      const isUniqueCollision =
        code === "11000" ||
        code === "23505" ||
        message.includes("E11000") ||
        message.includes("fixspinId");
      if (isUniqueCollision && attempt < maxAttempts) {
        continue;
      }
      if (isUniqueCollision) {
        throw new AppError(
          ERROR_CODES.ID_COLLISION,
          "Could not allocate a unique FixSpin ID. Please retry.",
          409
        );
      }
      throw err;
    }
  }

  throw new AppError(ERROR_CODES.ID_COLLISION, "Could not allocate FixSpin ID.", 409);
}

export async function registerDeviceInMongo(args: {
  db: Db;
  actorId: string;
  actorRole: UserRole;
  rawInput: unknown;
  idempotencyKey: string | null;
  requestId: string;
}) {
  const store = createMongoIdempotencyStore(args.db);
  return withIdempotency({
    store,
    actorId: args.actorId,
    endpoint: "POST:/api/devices",
    idempotencyKey: args.idempotencyKey,
    payload: args.rawInput,
    execute: async () => {
      const txPort: DeviceTxPort = {
        async registerDeviceTx(params) {
          return runInMongoTransaction(async (txDb, session) => {
            const now = new Date();
            const deviceId = randomUUID();
            const opts = session ? { session } : undefined;
            const ownerUser = await txDb
              .collection<{ phoneHash?: string | null; phoneMasked?: string | null }>("users")
              .findOne(
                { id: params.actorId },
                { projection: { phoneHash: 1, phoneMasked: 1 }, ...(opts ?? {}) }
              );

            await txDb.collection("devices").insertOne(
              {
                _id: deviceId as unknown as never,
                id: deviceId,
                fixspinId: params.fixspinId,
                regionCode: params.regionCode,
                category: params.category,
                brand: params.brand.trim(),
                model: params.model.trim(),
                modelNumber: params.modelNumber?.trim() || null,
                specs: params.specs ?? {},
                status: "active",
                verificationState: "owner_declared",
                ownerPhoneHash: ownerUser?.phoneHash ?? null,
                ownerPhoneMasked: ownerUser?.phoneMasked ?? null,
                createdBy: params.actorId,
                createdAt: now,
                updatedAt: now
              },
              opts
            );

            const ownId = randomUUID();
            await txDb.collection("device_ownerships").insertOne(
              {
                _id: ownId as unknown as never,
                id: ownId,
                deviceId,
                ownerId: params.actorId,
                acquisitionType: "manual_registration",
                startedAt: now,
                endedAt: null,
                createdAt: now
              },
              opts
            );

            if (params.encryptedIdentifiers.length > 0) {
              await txDb.collection("device_identifiers").insertMany(
                params.encryptedIdentifiers.map((item) => {
                  const id = randomUUID();
                  return {
                    _id: id as unknown as never,
                    id,
                    deviceId,
                    identifierType: item.identifierType,
                    ciphertext: item.ciphertext,
                    iv: item.iv,
                    authTag: item.authTag,
                    keyVersion: item.keyVersion,
                    hmacSha256: item.hmacSha256,
                    last4: item.last4,
                    createdAt: now
                  };
                }),
                opts
              );
            }

            await writeAuditLog(
              txDb,
              {
                actorId: params.actorId,
                actorRole: args.actorRole,
                action: "device.registered",
                targetType: "device",
                targetId: deviceId,
                requestId: params.requestId,
                metadata: { fixspin_id: params.fixspinId, category: params.category }
              },
              session
            );

            return deviceId;
          });
        }
      };

      const result = await registerDeviceWithRetry({
        txPort,
        actorId: args.actorId,
        actorRole: args.actorRole,
        rawInput: args.rawInput,
        requestId: args.requestId
      });

      return {
        statusCode: 201,
        body: {
          deviceId: result.deviceId,
          fixspinId: result.fixspinId
        }
      };
    }
  });
}

export async function listMyDevices(args: {
  db: Db;
  actorId: string;
  cursor?: string | null;
  limit?: number;
}): Promise<{ items: DeviceListItem[]; nextCursor: string | null }> {
  const pageSize = Math.min(Math.max(args.limit ?? 20, 1), 50);

  const ownerships = await args.db
    .collection<{ deviceId: string }>("device_ownerships")
    .find({ ownerId: args.actorId, endedAt: null })
    .toArray();

  if (ownerships.length === 0) {
    return { items: [], nextCursor: null };
  }

  const deviceIds = ownerships.map((o) => o.deviceId);
  const filter: Record<string, unknown> = { id: { $in: deviceIds } };
  if (args.cursor) {
    const cursorDate = new Date(args.cursor);
    if (!Number.isNaN(cursorDate.getTime())) {
      filter.createdAt = { $lt: cursorDate };
    }
  }

  const rows = await args.db
    .collection<{
      id: string;
      fixspinId: string;
      category: string;
      brand: string;
      model: string;
      status: string;
      verificationState: string;
      createdAt: Date;
    }>("devices")
    .find(filter)
    .sort({ createdAt: -1, _id: -1 })
    .limit(pageSize + 1)
    .toArray();

  const hasMore = rows.length > pageSize;
  const slice = hasMore ? rows.slice(0, pageSize) : rows;
  const last = slice[slice.length - 1];
  const nextCursor = hasMore && last ? last.createdAt.toISOString() : null;

  return {
    items: slice.map((r) => ({
      id: r.id,
      fixspinId: r.fixspinId,
      category: r.category,
      brand: r.brand,
      model: r.model,
      status: r.status,
      verificationState: r.verificationState,
      createdAt: r.createdAt.toISOString()
    })),
    nextCursor
  };
}

export async function getDevicePassportByFixSpinId(args: {
  db: Db;
  actorId: string;
  actorRole: UserRole;
  rawFixSpinId: string;
  requestId: string;
  adminReason?: string;
}): Promise<DevicePassportView> {
  const check = validateFixSpinId(args.rawFixSpinId);
  if (!check.valid || !check.normalized) {
    throw new AppError(ERROR_CODES.NOT_FOUND_OR_DENIED, "Not found or access not granted.", 404);
  }

  const device = await args.db
    .collection<{
      id: string;
      fixspinId: string;
      regionCode: string;
      category: string;
      brand: string;
      model: string;
      modelNumber: string | null;
      specs: Record<string, unknown>;
      status: string;
      verificationState: string;
      createdAt: Date;
      updatedAt: Date;
    }>("devices")
    .findOne({ fixspinId: check.normalized });

  if (!device) {
    throw new AppError(ERROR_CODES.NOT_FOUND_OR_DENIED, "Not found or access not granted.", 404);
  }

  const ownRow = await args.db
    .collection<{ startedAt: Date }>("device_ownerships")
    .findOne({ deviceId: device.id, ownerId: args.actorId, endedAt: null });

  const isOwner = Boolean(ownRow);
  const activeGrants = isOwner ? [] : await getActiveGrantsForUser(args.db, device.id, args.actorId);
  const hasPassportGrant = activeGrants.some((g) => g.scope.includes("view_passport"));

  if (!isOwner && !hasPassportGrant && args.actorRole !== "platform_admin") {
    throw new AppError(ERROR_CODES.NOT_FOUND_OR_DENIED, "Not found or access not granted.", 404);
  }

  const accessMode: DevicePassportView["accessMode"] = isOwner
    ? "owner"
    : hasPassportGrant
      ? "grant"
      : "platform_admin";

  let grantScopes: string[] = [];
  if (isOwner) {
    grantScopes = ["view_passport", "view_repairs", "create_repair"];
  } else if (hasPassportGrant) {
    const scopeSet = new Set<string>();
    for (const g of activeGrants) {
      for (const s of g.scope) scopeSet.add(s);
    }
    grantScopes = [...scopeSet];
  } else if (accessMode === "platform_admin") {
    if (!args.adminReason || args.adminReason.trim().length < 5) {
      throw new AppError(
        ERROR_CODES.FORBIDDEN,
        "Platform administrator inspection requires an audit reason.",
        403
      );
    }
    await writeAuditLog(args.db, {
      actorId: args.actorId,
      actorRole: args.actorRole,
      action: "admin.device_passport_viewed",
      targetType: "device",
      targetId: device.id,
      requestId: args.requestId,
      metadata: { reason: args.adminReason.trim().slice(0, 300) }
    });
  }

  // Projection strictly excludes ciphertext, iv, authTag, hmacSha256
  const idRows = await args.db
    .collection<{
      id: string;
      identifierType: string;
      last4: string;
      keyVersion: string;
      createdAt: Date;
    }>("device_identifiers")
    .find(
      { deviceId: device.id },
      { projection: { id: 1, identifierType: 1, last4: 1, keyVersion: 1, createdAt: 1 } }
    )
    .sort({ createdAt: 1 })
    .toArray();

  return {
    id: device.id,
    fixspinId: device.fixspinId,
    regionCode: device.regionCode,
    category: device.category,
    brand: device.brand,
    model: device.model,
    modelNumber: device.modelNumber ?? null,
    specs: device.specs ?? {},
    status: device.status,
    verificationState: device.verificationState,
    createdAt: device.createdAt.toISOString(),
    updatedAt: device.updatedAt.toISOString(),
    accessMode,
    grantScopes,
    identifiers: idRows.map((row) => ({
      id: row.id,
      identifierType: row.identifierType,
      maskedValue: maskIdentifierLast4(row.last4),
      keyVersion: row.keyVersion,
      createdAt: row.createdAt.toISOString()
    })),
    ownershipStartedAt: ownRow?.startedAt ? ownRow.startedAt.toISOString() : null
  };
}

export async function updateOwnedDevice(args: {
  db: Db;
  actorId: string;
  rawFixSpinId: string;
  rawInput: unknown;
}): Promise<{ fixspinId: string }> {
  const check = validateFixSpinId(args.rawFixSpinId);
  if (!check.valid || !check.normalized) {
    throw new AppError(ERROR_CODES.NOT_FOUND_OR_DENIED, "Not found or access not granted.", 404);
  }
  const parsed = UpdateDeviceInputSchema.safeParse(args.rawInput);
  if (!parsed.success) {
    throw new AppError(
      ERROR_CODES.VALIDATION_ERROR,
      parsed.error.issues[0]?.message ?? "Invalid update payload.",
      400
    );
  }
  const device = await args.db
    .collection<{ id: string; fixspinId: string }>("devices")
    .findOne({ fixspinId: check.normalized });
  if (!device || !(await isCurrentDeviceOwner(args.db, device.id, args.actorId))) {
    throw new AppError(ERROR_CODES.NOT_FOUND_OR_DENIED, "Not found or access not granted.", 404);
  }

  const input: UpdateDeviceInput = parsed.data;
  const patch: Record<string, unknown> = { updatedAt: new Date() };
  if (input.brand !== undefined) patch.brand = input.brand;
  if (input.model !== undefined) patch.model = input.model;
  if (input.modelNumber !== undefined) patch.modelNumber = input.modelNumber;
  if (input.specs !== undefined) patch.specs = input.specs;

  await args.db.collection("devices").updateOne({ id: device.id }, { $set: patch });
  return { fixspinId: device.fixspinId };
}
