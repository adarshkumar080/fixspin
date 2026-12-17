import { NextResponse } from "next/server";
import { AppError, ERROR_CODES } from "@fixspin/shared";
import {
  getRequestId,
  requireAuthenticatedActor,
  toErrorResponse
} from "@/lib/request-context";
import { isCurrentDeviceOwner } from "@/lib/db/permissions";
import { openDisputeInMongo, resolveDisputeInMongo } from "@/lib/services/repair-service";

export async function GET(req: Request) {
  const requestId = getRequestId(req);
  try {
    const { actor, db } = await requireAuthenticatedActor(req);
    const url = new URL(req.url);
    const limit = Math.min(Math.max(Number(url.searchParams.get("limit") ?? 25), 1), 50);

    const filter: Record<string, unknown> = {};
    if (actor.role !== "platform_admin") {
      const owned = await db
        .collection<{ deviceId: string }>("device_ownerships")
        .find({ ownerId: actor.id, endedAt: null })
        .toArray();
      filter.$or = [
        { openedBy: actor.id },
        ...(owned.length ? [{ deviceId: { $in: owned.map((o) => o.deviceId) } }] : [])
      ];
    }

    const rows = await db
      .collection<{
        id: string;
        deviceId: string;
        repairJobId: string | null;
        openedBy: string;
        reason: string;
        status: string;
        resolutionNotes: string | null;
        createdAt: Date;
      }>("disputes")
      .find(filter)
      .sort({ createdAt: -1 })
      .limit(limit)
      .toArray();

    const disputes = [];
    for (const d of rows) {
      if (
        actor.role === "platform_admin" ||
        d.openedBy === actor.id ||
        (await isCurrentDeviceOwner(db, d.deviceId, actor.id))
      ) {
        const dev = await db
          .collection<{ fixspinId: string; brand: string; model: string }>("devices")
          .findOne({ id: d.deviceId });
        disputes.push({
          id: d.id,
          device_id: d.deviceId,
          repair_job_id: d.repairJobId,
          reason: d.reason,
          status: d.status,
          resolution_notes: d.resolutionNotes,
          created_at: d.createdAt.toISOString(),
          devices: dev ? { fixspin_id: dev.fixspinId, brand: dev.brand, model: dev.model } : null
        });
      }
    }

    return NextResponse.json({ disputes }, { headers: { "x-request-id": requestId } });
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

    const res = await openDisputeInMongo({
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

export async function PATCH(req: Request) {
  const requestId = getRequestId(req);
  try {
    const { actor, db } = await requireAuthenticatedActor(req);
    const body = (await req.json().catch(() => null)) as {
      disputeId?: string;
      status?: string;
      resolutionNotes?: string;
    } | null;

    if (!body?.disputeId) {
      throw new AppError(ERROR_CODES.VALIDATION_ERROR, "disputeId is required.", 400);
    }

    const res = await resolveDisputeInMongo({
      db,
      actorId: actor.id,
      actorRole: actor.role,
      disputeId: body.disputeId,
      rawInput: {
        status: body.status,
        resolutionNotes: body.resolutionNotes
      },
      requestId
    });

    return NextResponse.json({ dispute: res }, { headers: { "x-request-id": requestId } });
  } catch (err) {
    return toErrorResponse(err, requestId);
  }
}
