import { randomUUID } from "node:crypto";
import type { ClientSession, Db } from "mongodb";

export async function writeAuditLog(
  db: Db,
  args: {
    actorId: string | null;
    actorRole: string | null;
    action: string;
    targetType: string;
    targetId: string;
    requestId: string;
    metadata?: Record<string, unknown>;
  },
  session?: ClientSession
): Promise<string> {
  const id = randomUUID();
  await db.collection("audit_logs").insertOne(
    {
      _id: id as unknown as never,
      id,
      actorId: args.actorId,
      actorRole: args.actorRole,
      action: args.action,
      targetType: args.targetType,
      targetId: args.targetId,
      requestId: args.requestId,
      metadata: args.metadata ?? {},
      createdAt: new Date()
    },
    session ? { session } : undefined
  );
  return id;
}
