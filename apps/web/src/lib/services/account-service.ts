import { randomUUID } from "node:crypto";
import type { Db } from "mongodb";
import { AppError, ERROR_CODES } from "@fixspin/shared";
import { runInMongoTransaction } from "@/lib/db/mongo";
import { writeAuditLog } from "@/lib/db/audit";

export async function anonymizeAccountInMongo(args: {
  db?: Db;
  actorId: string;
  requestId: string;
}) {
  return runInMongoTransaction(async (txDb, session) => {
    const opts = session ? { session } : undefined;
    const user = await txDb
      .collection<{ id: string; role: string; isAnonymized: boolean }>("users")
      .findOne({ id: args.actorId }, opts);
    if (!user) {
      throw new AppError(ERROR_CODES.NOT_FOUND_OR_DENIED, "Profile not found.", 404);
    }
    if (user.isAnonymized) {
      return { anonymized: true, alreadyAnonymized: true };
    }

    const openDisputes = await txDb.collection("disputes").countDocuments(
      { openedBy: args.actorId, status: { $in: ["open", "under_review"] } },
      opts
    );
    if (openDisputes > 0) {
      throw new AppError(
        ERROR_CODES.CONFLICT,
        "Resolve open disputes before deleting your account.",
        409
      );
    }

    const now = new Date();
    await txDb
      .collection("access_codes")
      .updateMany({ issuedBy: args.actorId, revokedAt: null }, { $set: { revokedAt: now } }, opts);
    await txDb
      .collection("access_grants")
      .updateMany(
        {
          $or: [
            { grantedBy: args.actorId },
            { granteeType: "user", granteeId: args.actorId }
          ],
          revokedAt: null
        },
        { $set: { revokedAt: now, revokedBy: args.actorId } },
        opts
      );
    await txDb
      .collection("business_members")
      .updateMany(
        { userId: args.actorId, status: { $in: ["invited", "active"] } },
        { $set: { status: "removed", updatedAt: now } },
        opts
      );
    await txDb.collection("profile_contact_emails").deleteMany({ userId: args.actorId }, opts);
    await txDb.collection("sessions").deleteMany({ userId: args.actorId }, opts);

    const anonymizedEmail = `deleted+${randomUUID()}@anonymized.invalid`;
    await txDb.collection("users").updateOne(
      { id: args.actorId },
      {
        $set: {
          displayName: "Deleted user",
          email: anonymizedEmail,
          emailNormalized: anonymizedEmail,
          phoneMasked: null,
          isAnonymized: true,
          deletedAt: now,
          updatedAt: now
        }
      },
      opts
    );

    await writeAuditLog(
      txDb,
      {
        actorId: args.actorId,
        actorRole: user.role,
        action: "account.anonymized",
        targetType: "profile",
        targetId: args.actorId,
        requestId: args.requestId,
        metadata: { retained_repair_integrity: true }
      },
      session
    );

    return { anonymized: true, alreadyAnonymized: false, deletedAt: now.toISOString() };
  });
}
