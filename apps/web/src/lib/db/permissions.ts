import type { Db } from "mongodb";
import type { AccessScope, UserRole } from "@fixspin/shared";

export async function isCurrentDeviceOwner(
  db: Db,
  deviceId: string,
  userId: string
): Promise<boolean> {
  const doc = await db.collection("device_ownerships").findOne(
    { deviceId, ownerId: userId, endedAt: null },
    { projection: { _id: 1 } }
  );
  return Boolean(doc);
}

export async function isActiveBusinessMember(
  db: Db,
  businessId: string,
  userId: string
): Promise<boolean> {
  const [member, biz] = await Promise.all([
    db.collection("business_members").findOne(
      { businessId, userId, status: "active" },
      { projection: { _id: 1 } }
    ),
    db.collection("businesses").findOne(
      { id: businessId, status: "active" },
      { projection: { _id: 1 } }
    )
  ]);
  return Boolean(member && biz);
}

export async function isActiveShopAdmin(
  db: Db,
  businessId: string,
  userId: string
): Promise<boolean> {
  const [member, biz] = await Promise.all([
    db.collection("business_members").findOne(
      { businessId, userId, memberRole: "shop_admin", status: "active" },
      { projection: { _id: 1 } }
    ),
    db.collection("businesses").findOne(
      { id: businessId, status: "active" },
      { projection: { _id: 1 } }
    )
  ]);
  return Boolean(member && biz);
}

export async function getActiveUserBusinessIds(db: Db, userId: string): Promise<string[]> {
  const memberships = await db
    .collection<{ businessId: string }>("business_members")
    .find({ userId, status: "active" })
    .toArray();
  if (memberships.length === 0) return [];
  const candidateIds = memberships.map((m) => m.businessId);
  const activeBusinesses = await db
    .collection<{ id: string }>("businesses")
    .find({ id: { $in: candidateIds }, status: "active" })
    .toArray();
  return activeBusinesses.map((b) => b.id);
}

export async function getActiveGrantsForUser(
  db: Db,
  deviceId: string,
  userId: string
): Promise<Array<{ id: string; scope: AccessScope[]; granteeType: string; granteeId: string }>> {
  const now = new Date();
  const businessIds = await getActiveUserBusinessIds(db, userId);

  const orFilters: Array<Record<string, unknown>> = [
    { granteeType: "user", granteeId: userId }
  ];
  if (businessIds.length > 0) {
    orFilters.push({ granteeType: "business", granteeId: { $in: businessIds } });
  }

  const rows = await db
    .collection<{ id: string; scope: AccessScope[]; granteeType: string; granteeId: string }>(
      "access_grants"
    )
    .find({
      deviceId,
      revokedAt: null,
      expiresAt: { $gt: now },
      $or: orFilters
    })
    .toArray();

  return rows;
}

export async function hasActiveDeviceGrant(
  db: Db,
  deviceId: string,
  userId: string,
  requiredScope: AccessScope
): Promise<boolean> {
  const grants = await getActiveGrantsForUser(db, deviceId, userId);
  return grants.some((g) => g.scope.includes(requiredScope));
}

export async function canViewRepairJob(
  db: Db,
  job: {
    deviceId: string;
    customerId: string;
    technicianId: string | null;
    businessId: string | null;
    createdAt: Date;
  },
  userId: string,
  role: UserRole
): Promise<boolean> {
  if (role === "platform_admin") return true;
  if (job.technicianId === userId) return true;
  if (await isCurrentDeviceOwner(db, job.deviceId, userId)) return true;

  if (job.customerId === userId) {
    const tenure = await db.collection("device_ownerships").findOne({
      deviceId: job.deviceId,
      ownerId: userId,
      startedAt: { $lte: job.createdAt },
      $or: [{ endedAt: null }, { endedAt: { $gte: job.createdAt } }]
    });
    if (tenure) return true;
  }

  if (job.businessId && (await isActiveBusinessMember(db, job.businessId, userId))) {
    return true;
  }

  if (await hasActiveDeviceGrant(db, job.deviceId, userId, "view_repairs")) {
    return true;
  }

  return false;
}
