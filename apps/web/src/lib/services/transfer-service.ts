import { randomUUID } from "node:crypto";
import type { Db } from "mongodb";
import {
  AppError,
  CreateShareLinkInputSchema,
  ERROR_CODES,
  InitiateTransferInputSchema,
  TransferActionInputSchema,
  maskIdentifierLast4,
  type UserRole
} from "@fixspin/shared";
import {
  generateOpaqueToken,
  hashOpaqueToken,
  hashRecipientEmail
} from "@fixspin/shared/crypto";
import { requireCryptoConfig } from "@/lib/env";
import { runInMongoTransaction } from "@/lib/db/mongo";
import { writeAuditLog } from "@/lib/db/audit";
import { isCurrentDeviceOwner } from "@/lib/db/permissions";

export async function initiateTransferInMongo(args: {
  db: Db;
  actorId: string;
  actorRole: UserRole;
  rawInput: unknown;
  requestId: string;
}): Promise<{ transferId: string; inviteToken: string }> {
  const parsed = InitiateTransferInputSchema.safeParse(args.rawInput);
  if (!parsed.success) {
    throw new AppError(
      ERROR_CODES.VALIDATION_ERROR,
      parsed.error.issues[0]?.message ?? "Invalid transfer request.",
      400
    );
  }
  const input = parsed.data;
  const cryptoCfg = requireCryptoConfig();
  const inviteToken = generateOpaqueToken();
  const tokenHash = hashOpaqueToken(inviteToken, cryptoCfg.hmacKeyHex);
  const toEmailHash = hashRecipientEmail(input.toEmail, cryptoCfg.hmacKeyHex);

  const transferId = await runInMongoTransaction(async (txDb, session) => {
    const opts = session ? { session } : undefined;
    if (!(await isCurrentDeviceOwner(txDb, input.deviceId, args.actorId))) {
      throw new AppError(ERROR_CODES.FORBIDDEN, "Only current owner may initiate a transfer.", 403);
    }

    const now = new Date();
    // Expire stale pending transfers before inserting
    await txDb.collection("ownership_transfers").updateMany(
      { deviceId: input.deviceId, status: "pending", expiresAt: { $lte: now } },
      { $set: { status: "expired" } },
      opts
    );

    const days = Math.max(1, Math.min(input.expiryDays ?? 7, 30));
    const expiresAt = new Date(now.getTime() + days * 86_400_000);
    const id = randomUUID();

    try {
      await txDb.collection("ownership_transfers").insertOne(
        {
          _id: id as unknown as never,
          id,
          deviceId: input.deviceId,
          fromOwnerId: args.actorId,
          toEmailHash,
          toUserId: null,
          tokenHash,
          status: "pending",
          expiresAt,
          completedAt: null,
          createdAt: now
        },
        opts
      );
    } catch {
      throw new AppError(
        ERROR_CODES.CONFLICT,
        "A pending ownership transfer already exists for this device.",
        409
      );
    }

    await writeAuditLog(
      txDb,
      {
        actorId: args.actorId,
        actorRole: args.actorRole,
        action: "transfer.initiated",
        targetType: "ownership_transfer",
        targetId: id,
        requestId: args.requestId,
        metadata: { device_id: input.deviceId, expires_days: days }
      },
      session
    );

    return id;
  });

  return { transferId, inviteToken };
}

export async function handleTransferActionInMongo(args: {
  db: Db;
  actorId: string;
  actorRole: UserRole;
  actorEmail: string;
  transferId: string;
  rawInput: unknown;
  requestId: string;
}) {
  const parsed = TransferActionInputSchema.safeParse(args.rawInput);
  if (!parsed.success) {
    throw new AppError(
      ERROR_CODES.VALIDATION_ERROR,
      parsed.error.issues[0]?.message ?? "Invalid transfer action.",
      400
    );
  }
  const input = parsed.data;
  const cryptoCfg = requireCryptoConfig();

  if (input.action === "accept") {
    if (!input.token) {
      throw new AppError(ERROR_CODES.VALIDATION_ERROR, "Transfer token is required.", 400);
    }
    if (args.actorRole !== "customer") {
      throw new AppError(
        ERROR_CODES.FORBIDDEN,
        "Only customer accounts may accept device ownership.",
        403
      );
    }

    const tokenHash = hashOpaqueToken(input.token, cryptoCfg.hmacKeyHex);
    const actorEmailHash = hashRecipientEmail(args.actorEmail, cryptoCfg.hmacKeyHex);

    return runInMongoTransaction(async (txDb, session) => {
      const opts = session ? { session } : undefined;
      const now = new Date();
      const transfer = await txDb
        .collection<{
          id: string;
          deviceId: string;
          fromOwnerId: string;
          toEmailHash: string;
          status: string;
          expiresAt: Date;
        }>("ownership_transfers")
        .findOne({ tokenHash }, opts);

      if (!transfer) {
        throw new AppError(ERROR_CODES.NOT_FOUND_OR_DENIED, "Transfer not found.", 404);
      }
      if (transfer.status !== "pending") {
        throw new AppError(ERROR_CODES.CONFLICT, "Transfer is no longer pending.", 409);
      }
      if (transfer.expiresAt <= now) {
        await txDb
          .collection("ownership_transfers")
          .updateOne({ id: transfer.id }, { $set: { status: "expired" } }, opts);
        throw new AppError(ERROR_CODES.CONFLICT, "Transfer invitation has expired.", 409);
      }
      if (transfer.fromOwnerId === args.actorId) {
        throw new AppError(ERROR_CODES.FORBIDDEN, "Cannot transfer device to yourself.", 403);
      }
      if (transfer.toEmailHash !== actorEmailHash) {
        throw new AppError(
          ERROR_CODES.FORBIDDEN,
          "Transfer invitation is addressed to another email.",
          403
        );
      }

      // Close prior owner tenure & open new owner tenure atomically (§5.5)
      await txDb
        .collection("device_ownerships")
        .updateMany({ deviceId: transfer.deviceId, endedAt: null }, { $set: { endedAt: now } }, opts);

      const newOwnId = randomUUID();
      await txDb.collection("device_ownerships").insertOne(
        {
          _id: newOwnId as unknown as never,
          id: newOwnId,
          deviceId: transfer.deviceId,
          ownerId: args.actorId,
          acquisitionType: "transfer",
          startedAt: now,
          endedAt: null,
          createdAt: now
        },
        opts
      );

      // Revoke ALL prior owner's active access codes, grants, and share links
      await txDb
        .collection("access_codes")
        .updateMany({ deviceId: transfer.deviceId, revokedAt: null }, { $set: { revokedAt: now } }, opts);
      await txDb.collection("access_grants").updateMany(
        { deviceId: transfer.deviceId, revokedAt: null },
        { $set: { revokedAt: now, revokedBy: args.actorId } },
        opts
      );
      await txDb
        .collection("share_links")
        .updateMany({ deviceId: transfer.deviceId, revokedAt: null }, { $set: { revokedAt: now } }, opts);

      await txDb.collection("ownership_transfers").updateOne(
        { id: transfer.id },
        { $set: { status: "accepted", toUserId: args.actorId, completedAt: now } },
        opts
      );

      const newOwnerUser = await txDb
        .collection<{ phoneHash?: string | null; phoneMasked?: string | null }>("users")
        .findOne(
          { id: args.actorId },
          { projection: { phoneHash: 1, phoneMasked: 1 }, ...(opts ?? {}) }
        );

      await txDb.collection("devices").updateOne(
        { id: transfer.deviceId },
        {
          $set: {
            status: "active",
            ownerPhoneHash: newOwnerUser?.phoneHash ?? null,
            ownerPhoneMasked: newOwnerUser?.phoneMasked ?? null,
            updatedAt: now
          }
        },
        opts
      );

      await writeAuditLog(
        txDb,
        {
          actorId: args.actorId,
          actorRole: args.actorRole,
          action: "transfer.accepted",
          targetType: "ownership_transfer",
          targetId: transfer.id,
          requestId: args.requestId,
          metadata: { device_id: transfer.deviceId }
        },
        session
      );

      return { transferId: transfer.id, deviceId: transfer.deviceId };
    });
  }

  return runInMongoTransaction(async (txDb, session) => {
    const opts = session ? { session } : undefined;
    const now = new Date();
    const transfer = await txDb
      .collection<{
        id: string;
        deviceId: string;
        fromOwnerId: string;
        toUserId: string | null;
        status: string;
      }>("ownership_transfers")
      .findOne({ id: args.transferId }, opts);

    if (!transfer) {
      throw new AppError(ERROR_CODES.NOT_FOUND_OR_DENIED, "Transfer not found.", 404);
    }

    if (input.action === "cancel") {
      if (transfer.fromOwnerId !== args.actorId && args.actorRole !== "platform_admin") {
        throw new AppError(ERROR_CODES.FORBIDDEN, "Not authorized to cancel this transfer.", 403);
      }
      if (transfer.status !== "pending") {
        throw new AppError(ERROR_CODES.CONFLICT, "Only pending transfers can be cancelled.", 409);
      }
      await txDb
        .collection("ownership_transfers")
        .updateOne({ id: transfer.id }, { $set: { status: "cancelled" } }, opts);
    } else if (input.action === "dispute") {
      if (
        transfer.fromOwnerId !== args.actorId &&
        transfer.toUserId !== args.actorId &&
        args.actorRole !== "platform_admin"
      ) {
        throw new AppError(ERROR_CODES.FORBIDDEN, "Not authorized to dispute this transfer.", 403);
      }
      await txDb
        .collection("ownership_transfers")
        .updateOne({ id: transfer.id }, { $set: { status: "disputed" } }, opts);
      await txDb
        .collection("devices")
        .updateOne({ id: transfer.deviceId }, { $set: { status: "disputed", updatedAt: now } }, opts);

      const disputeId = randomUUID();
      await txDb.collection("disputes").insertOne(
        {
          _id: disputeId as unknown as never,
          id: disputeId,
          deviceId: transfer.deviceId,
          repairJobId: null,
          openedBy: args.actorId,
          reason: input.reason?.trim() || "Transfer disputed",
          status: "open",
          resolutionNotes: null,
          resolvedBy: null,
          resolvedAt: null,
          createdAt: now,
          updatedAt: now
        },
        opts
      );
    }

    await writeAuditLog(
      txDb,
      {
        actorId: args.actorId,
        actorRole: args.actorRole,
        action: `transfer.${input.action}`,
        targetType: "ownership_transfer",
        targetId: transfer.id,
        requestId: args.requestId,
        metadata: { device_id: transfer.deviceId }
      },
      session
    );

    return { transferId: transfer.id, action: input.action, at: now.toISOString() };
  });
}

export async function createShareLinkInMongo(args: {
  db: Db;
  actorId: string;
  actorRole: UserRole;
  rawInput: unknown;
  requestId: string;
}): Promise<{ id: string; shareToken: string; expiresAt: string; scope: string[] }> {
  const parsed = CreateShareLinkInputSchema.safeParse(args.rawInput);
  if (!parsed.success) {
    throw new AppError(
      ERROR_CODES.VALIDATION_ERROR,
      parsed.error.issues[0]?.message ?? "Invalid share link request.",
      400
    );
  }
  const input = parsed.data;
  if (!(await isCurrentDeviceOwner(args.db, input.deviceId, args.actorId))) {
    throw new AppError(
      ERROR_CODES.FORBIDDEN,
      "Only the current device owner can create share links.",
      403
    );
  }

  const cryptoCfg = requireCryptoConfig();
  const shareToken = generateOpaqueToken();
  const tokenHash = hashOpaqueToken(shareToken, cryptoCfg.hmacKeyHex);
  const now = new Date();
  const expiresAt = new Date(now.getTime() + input.expiresInHours * 3600_000);
  const id = randomUUID();

  await args.db.collection("share_links").insertOne({
    _id: id as unknown as never,
    id,
    deviceId: input.deviceId,
    createdBy: args.actorId,
    tokenHash,
    scope: input.scope,
    expiresAt,
    revokedAt: null,
    createdAt: now
  });

  await writeAuditLog(args.db, {
    actorId: args.actorId,
    actorRole: args.actorRole,
    action: "share_link.created",
    targetType: "share_link",
    targetId: id,
    requestId: args.requestId,
    metadata: { device_id: input.deviceId, scope: input.scope }
  });

  return {
    id,
    shareToken,
    expiresAt: expiresAt.toISOString(),
    scope: input.scope
  };
}

export async function resolveShareLinkInMongo(args: {
  db: Db;
  rawToken: string;
}) {
  const cryptoCfg = requireCryptoConfig();
  const tokenHash = hashOpaqueToken(args.rawToken, cryptoCfg.hmacKeyHex);
  const now = new Date();

  const link = await args.db
    .collection<{
      deviceId: string;
      scope: string[];
      expiresAt: Date;
    }>("share_links")
    .findOne({ tokenHash, revokedAt: null, expiresAt: { $gt: now } });

  if (!link) {
    throw new AppError(
      ERROR_CODES.NOT_FOUND_OR_DENIED,
      "Share link is invalid, expired, or revoked.",
      404
    );
  }

  const device = await args.db
    .collection<{
      id: string;
      fixspinId: string;
      category: string;
      brand: string;
      model: string;
      modelNumber: string | null;
      status: string;
      verificationState: string;
    }>("devices")
    .findOne({ id: link.deviceId });

  if (!device) {
    throw new AppError(
      ERROR_CODES.NOT_FOUND_OR_DENIED,
      "Share link is invalid, expired, or revoked.",
      404
    );
  }

  const idRows = await args.db
    .collection<{ identifierType: string; last4: string }>("device_identifiers")
    .find({ deviceId: device.id }, { projection: { identifierType: 1, last4: 1 } })
    .toArray();

  let repairs: Array<{
    summary: string;
    workPerformed: string;
    totalAmountPaise: number;
    currency: string;
    finalizedAt: string;
  }> = [];

  if (link.scope.includes("view_repairs")) {
    const recRows = await args.db
      .collection<{
        summary: string;
        workPerformed: string;
        totalAmountPaise: number;
        currency: string;
        finalizedAt: Date;
      }>("repair_records")
      .find({ deviceId: device.id })
      .sort({ finalizedAt: -1 })
      .toArray();

    repairs = recRows.map((r) => ({
      summary: r.summary,
      workPerformed: r.workPerformed,
      totalAmountPaise: r.totalAmountPaise,
      currency: r.currency,
      finalizedAt: r.finalizedAt.toISOString()
    }));
  }

  return {
    fixspinId: device.fixspinId,
    category: device.category,
    brand: device.brand,
    model: device.model,
    modelNumber: device.modelNumber ?? null,
    status: device.status,
    verificationState: device.verificationState,
    scope: link.scope,
    expiresAt: link.expiresAt.toISOString(),
    identifiers: idRows.map((i) => ({
      identifierType: i.identifierType,
      maskedValue: maskIdentifierLast4(i.last4)
    })),
    repairs
  };
}
