import { NextResponse } from "next/server";
import { AppError, ERROR_CODES } from "@fixspin/shared";
import {
  getRequestId,
  requireAuthenticatedActor,
  toErrorResponse
} from "@/lib/request-context";
import { initiateTransferInMongo } from "@/lib/services/transfer-service";

export async function GET(req: Request) {
  const requestId = getRequestId(req);
  try {
    const { actor, db } = await requireAuthenticatedActor(req);
    const filter =
      actor.role === "platform_admin"
        ? {}
        : { $or: [{ fromOwnerId: actor.id }, { toUserId: actor.id }] };

    const rows = await db
      .collection<{
        id: string;
        deviceId: string;
        status: string;
        expiresAt: Date;
        completedAt: Date | null;
        createdAt: Date;
      }>("ownership_transfers")
      .find(filter)
      .sort({ createdAt: -1 })
      .limit(25)
      .toArray();

    const devIds = [...new Set(rows.map((r) => r.deviceId))];
    const devs =
      devIds.length > 0
        ? await db
            .collection<{ id: string; fixspinId: string; brand: string; model: string }>("devices")
            .find({ id: { $in: devIds } })
            .toArray()
        : [];
    const devMap = new Map(devs.map((d) => [d.id, d]));

    const transfers = rows.map((t) => {
      const d = devMap.get(t.deviceId);
      return {
        id: t.id,
        device_id: t.deviceId,
        status: t.status,
        expires_at: t.expiresAt.toISOString(),
        completed_at: t.completedAt ? t.completedAt.toISOString() : null,
        created_at: t.createdAt.toISOString(),
        devices: d ? { fixspin_id: d.fixspinId, brand: d.brand, model: d.model } : null
      };
    });

    return NextResponse.json({ transfers }, { headers: { "x-request-id": requestId } });
  } catch (err) {
    return toErrorResponse(err, requestId);
  }
}

export async function POST(req: Request) {
  const requestId = getRequestId(req);
  try {
    const { actor, db } = await requireAuthenticatedActor(req);
    const body = await req.json().catch(() => null);
    if (!body || typeof body !== "object") {
      throw new AppError(ERROR_CODES.VALIDATION_ERROR, "Invalid JSON request body.", 400);
    }

    const res = await initiateTransferInMongo({
      db,
      actorId: actor.id,
      actorRole: actor.role,
      rawInput: body,
      requestId
    });

    return NextResponse.json(res, { status: 201, headers: { "x-request-id": requestId } });
  } catch (err) {
    return toErrorResponse(err, requestId);
  }
}
