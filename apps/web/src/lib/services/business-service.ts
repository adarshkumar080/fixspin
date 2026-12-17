import { randomUUID } from "node:crypto";
import type { Db } from "mongodb";
import {
  AppError,
  CreateBusinessInputSchema,
  ERROR_CODES,
  InviteBusinessMemberSchema,
  UpdateBusinessMemberStatusSchema,
  type UserRole
} from "@fixspin/shared";
import { runInMongoTransaction } from "@/lib/db/mongo";
import { writeAuditLog } from "@/lib/db/audit";
import { isActiveShopAdmin } from "@/lib/db/permissions";

export async function createBusiness(args: {
  db: Db;
  actorId: string;
  actorRole: UserRole;
  rawInput: unknown;
  requestId: string;
}): Promise<{ businessId: string }> {
  if (args.actorRole !== "shop_admin" && args.actorRole !== "platform_admin") {
    throw new AppError(
      ERROR_CODES.FORBIDDEN,
      "Only shop_admin or platform_admin accounts may create repair shops.",
      403
    );
  }
  const parsed = CreateBusinessInputSchema.safeParse(args.rawInput);
  if (!parsed.success) {
    throw new AppError(
      ERROR_CODES.VALIDATION_ERROR,
      parsed.error.issues[0]?.message ?? "Invalid business details.",
      400
    );
  }
  const input = parsed.data;

  const businessId = await runInMongoTransaction(async (txDb, session) => {
    const opts = session ? { session } : undefined;
    const now = new Date();
    const id = randomUUID();

    await txDb.collection("businesses").insertOne(
      {
        _id: id as unknown as never,
        id,
        name: input.name.trim(),
        city: input.city?.trim() || null,
        regionCode: input.regionCode.toUpperCase(),
        status: "active",
        createdBy: args.actorId,
        createdAt: now,
        updatedAt: now
      },
      opts
    );

    const memberId = randomUUID();
    await txDb.collection("business_members").insertOne(
      {
        _id: memberId as unknown as never,
        id: memberId,
        businessId: id,
        userId: args.actorId,
        memberRole: "shop_admin",
        status: "active",
        invitedBy: args.actorId,
        approvedBy: args.actorId,
        createdAt: now,
        updatedAt: now
      },
      opts
    );

    await writeAuditLog(
      txDb,
      {
        actorId: args.actorId,
        actorRole: args.actorRole,
        action: "business.created",
        targetType: "business",
        targetId: id,
        requestId: args.requestId,
        metadata: { name: input.name.trim() }
      },
      session
    );

    return id;
  });

  return { businessId };
}

export async function onboardShopAccount(args: {
  db: Db;
  actorId: string;
  name: string;
  city: string | null;
  regionCode: string;
  requestId: string;
}): Promise<string> {
  return runInMongoTransaction(async (txDb, session) => {
    const opts = session ? { session } : undefined;
    const user = await txDb
      .collection<{ role: UserRole }>("users")
      .findOne({ id: args.actorId }, opts);
    if (!user || !["customer", "shop_admin"].includes(user.role)) {
      throw new AppError(ERROR_CODES.FORBIDDEN, "Account cannot create a shop.", 403);
    }

    const existing = await txDb
      .collection<{ id: string }>("businesses")
      .findOne({ createdBy: args.actorId }, opts);
    if (existing) {
      if (user.role === "customer") {
        await txDb
          .collection("users")
          .updateOne({ id: args.actorId }, { $set: { role: "shop_admin", updatedAt: new Date() } }, opts);
      }
      return existing.id;
    }

    const now = new Date();
    const businessId = randomUUID();

    await txDb.collection("users").updateOne(
      { id: args.actorId },
      { $set: { role: "shop_admin", updatedAt: now } },
      opts
    );

    await txDb.collection("businesses").insertOne(
      {
        _id: businessId as unknown as never,
        id: businessId,
        name: args.name.trim(),
        city: args.city?.trim() || null,
        regionCode: args.regionCode.toUpperCase(),
        status: "active",
        createdBy: args.actorId,
        createdAt: now,
        updatedAt: now
      },
      opts
    );

    const memberId = randomUUID();
    await txDb.collection("business_members").insertOne(
      {
        _id: memberId as unknown as never,
        id: memberId,
        businessId,
        userId: args.actorId,
        memberRole: "shop_admin",
        status: "active",
        invitedBy: args.actorId,
        approvedBy: args.actorId,
        createdAt: now,
        updatedAt: now
      },
      opts
    );

    await writeAuditLog(
      txDb,
      {
        actorId: args.actorId,
        actorRole: "shop_admin",
        action: "business.created",
        targetType: "business",
        targetId: businessId,
        requestId: args.requestId,
        metadata: { name: args.name.trim(), onboarding: true }
      },
      session
    );

    return businessId;
  });
}

export async function inviteBusinessMember(args: {
  db: Db;
  actorId: string;
  actorRole: UserRole;
  rawInput: unknown;
  requestId: string;
}): Promise<{ memberId: string }> {
  const parsed = InviteBusinessMemberSchema.safeParse(args.rawInput);
  if (!parsed.success) {
    throw new AppError(
      ERROR_CODES.VALIDATION_ERROR,
      parsed.error.issues[0]?.message ?? "Invalid member invitation.",
      400
    );
  }
  const input = parsed.data;

  if (
    args.actorRole !== "platform_admin" &&
    !(await isActiveShopAdmin(args.db, input.businessId, args.actorId))
  ) {
    throw new AppError(ERROR_CODES.FORBIDDEN, "Only active shop admins can invite members.", 403);
  }

  const targetUser = await args.db
    .collection<{ id: string }>("users")
    .findOne({ emailNormalized: input.userEmail.trim().toLowerCase(), isAnonymized: { $ne: true } });

  if (!targetUser) {
    throw new AppError(
      ERROR_CODES.NOT_FOUND_OR_DENIED,
      "No eligible FixSpin account matched that email address.",
      404
    );
  }

  const now = new Date();
  const memberId = randomUUID();
  try {
    await args.db.collection("business_members").insertOne({
      _id: memberId as unknown as never,
      id: memberId,
      businessId: input.businessId,
      userId: targetUser.id,
      memberRole: input.memberRole,
      status: "invited",
      invitedBy: args.actorId,
      approvedBy: null,
      createdAt: now,
      updatedAt: now
    });
  } catch {
    throw new AppError(ERROR_CODES.CONFLICT, "User is already associated with this shop.", 409);
  }

  await writeAuditLog(args.db, {
    actorId: args.actorId,
    actorRole: args.actorRole,
    action: "business_member.invited",
    targetType: "business_member",
    targetId: memberId,
    requestId: args.requestId,
    metadata: { business_id: input.businessId, member_role: input.memberRole }
  });

  return { memberId };
}

export async function updateBusinessMemberStatus(args: {
  db: Db;
  actorId: string;
  actorRole: UserRole;
  rawInput: unknown;
  requestId: string;
}): Promise<{ memberId: string; status: string }> {
  const parsed = UpdateBusinessMemberStatusSchema.safeParse(args.rawInput);
  if (!parsed.success) {
    throw new AppError(
      ERROR_CODES.VALIDATION_ERROR,
      parsed.error.issues[0]?.message ?? "Invalid member status update.",
      400
    );
  }
  const input = parsed.data;

  const member = await args.db
    .collection<{
      id: string;
      businessId: string;
      userId: string;
      memberRole: string;
      status: string;
    }>("business_members")
    .findOne({ id: input.memberId });

  if (!member) {
    throw new AppError(ERROR_CODES.NOT_FOUND_OR_DENIED, "Not found or access not granted.", 404);
  }

  if (
    args.actorRole !== "platform_admin" &&
    !(await isActiveShopAdmin(args.db, member.businessId, args.actorId))
  ) {
    throw new AppError(ERROR_CODES.NOT_FOUND_OR_DENIED, "Not found or access not granted.", 404);
  }

  const now = new Date();
  await args.db.collection("business_members").updateOne(
    { id: input.memberId },
    {
      $set: {
        status: input.status,
        updatedAt: now,
        ...(input.status === "active" ? { approvedBy: args.actorId } : {})
      }
    }
  );

  if (input.status === "active") {
    await args.db.collection("users").updateOne(
      { id: member.userId, role: "customer" },
      { $set: { role: member.memberRole, updatedAt: now } }
    );
  }

  await writeAuditLog(args.db, {
    actorId: args.actorId,
    actorRole: args.actorRole,
    action: `business_member.${input.status}`,
    targetType: "business_member",
    targetId: member.id,
    requestId: args.requestId,
    metadata: { business_id: member.businessId, status: input.status }
  });

  return {
    memberId: member.id,
    status: input.status
  };
}
