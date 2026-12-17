import { NextResponse } from "next/server";
import { AppError, ERROR_CODES } from "@fixspin/shared";
import {
  getRequestId,
  requireAuthenticatedActor,
  toErrorResponse
} from "@/lib/request-context";

export async function GET(req: Request) {
  const requestId = getRequestId(req);
  try {
    const { actor, db } = await requireAuthenticatedActor(req);
    const now = new Date();
    const in30Days = new Date(now.getTime() + 30 * 86_400_000);

    const owned = await db
      .collection<{ deviceId: string }>("device_ownerships")
      .find({ ownerId: actor.id, endedAt: null })
      .toArray();
    const ownedDeviceIds = owned.map((o) => o.deviceId);

    const [notifications, records] = await Promise.all([
      db
        .collection<{
          id: string;
          eventType: string;
          title: string;
          body: string;
          targetUrl: string | null;
          readAt: Date | null;
          createdAt: Date;
        }>("notifications")
        .find({ userId: actor.id })
        .sort({ createdAt: -1 })
        .limit(30)
        .toArray(),
      ownedDeviceIds.length > 0
        ? db
            .collection<{ id: string; deviceId: string; summary: string }>("repair_records")
            .find({ deviceId: { $in: ownedDeviceIds } })
            .toArray()
        : Promise.resolve([])
    ]);

    const recordIds = records.map((r) => r.id);
    const warranties =
      recordIds.length > 0
        ? await db
            .collection<{
              id: string;
              repairRecordId: string;
              coverageSummary: string;
              endsAt: Date;
            }>("repair_warranties")
            .find({
              repairRecordId: { $in: recordIds },
              endsAt: { $gte: now, $lte: in30Days }
            })
            .sort({ endsAt: 1 })
            .limit(20)
            .toArray()
        : [];

    return NextResponse.json(
      {
        notifications: notifications.map((n) => ({
          id: n.id,
          event_type: n.eventType,
          title: n.title,
          body: n.body,
          target_url: n.targetUrl,
          read_at: n.readAt ? n.readAt.toISOString() : null,
          created_at: n.createdAt.toISOString()
        })),
        expiringWarranties: warranties.map((w) => ({
          id: w.id,
          coverage_summary: w.coverageSummary,
          ends_at: w.endsAt.toISOString()
        }))
      },
      { headers: { "x-request-id": requestId } }
    );
  } catch (err) {
    return toErrorResponse(err, requestId);
  }
}

export async function PATCH(req: Request) {
  const requestId = getRequestId(req);
  try {
    const { actor, db } = await requireAuthenticatedActor(req);
    const body = (await req.json().catch(() => null)) as { notificationId?: string } | null;
    if (!body?.notificationId) {
      throw new AppError(ERROR_CODES.VALIDATION_ERROR, "notificationId is required.", 400);
    }

    const now = new Date();
    const updated = await db
      .collection<{ id: string }>("notifications")
      .findOneAndUpdate(
        { id: body.notificationId, userId: actor.id },
        { $set: { readAt: now } },
        { returnDocument: "after" }
      );

    if (!updated) {
      throw new AppError(ERROR_CODES.NOT_FOUND_OR_DENIED, "Notification not found.", 404);
    }

    return NextResponse.json(
      { id: updated.id, read_at: now.toISOString() },
      { headers: { "x-request-id": requestId } }
    );
  } catch (err) {
    return toErrorResponse(err, requestId);
  }
}
