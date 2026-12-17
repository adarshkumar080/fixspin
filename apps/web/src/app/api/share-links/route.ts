import { NextResponse } from "next/server";
import { AppError, ERROR_CODES } from "@fixspin/shared";
import {
  getRequestId,
  requireAuthenticatedActor,
  toErrorResponse
} from "@/lib/request-context";
import { writeAuditLog } from "@/lib/db/audit";
import { isCurrentDeviceOwner } from "@/lib/db/permissions";
import { createShareLinkInMongo } from "@/lib/services/transfer-service";

export async function GET(req: Request) {
  const requestId = getRequestId(req);
  try {
    const { actor, db } = await requireAuthenticatedActor(req);
    const url = new URL(req.url);
    const deviceId = url.searchParams.get("deviceId")?.trim();

    const filter: Record<string, unknown> = {};
    if (deviceId) filter.deviceId = deviceId;

    if (actor.role !== "platform_admin") {
      const owned = await db
        .collection<{ deviceId: string }>("device_ownerships")
        .find({ ownerId: actor.id, endedAt: null })
        .toArray();
      filter.deviceId = deviceId
        ? deviceId
        : { $in: owned.map((o) => o.deviceId) };
      if (deviceId && !(await isCurrentDeviceOwner(db, deviceId, actor.id))) {
        return NextResponse.json({ shareLinks: [] }, { headers: { "x-request-id": requestId } });
      }
    }

    const rows = await db
      .collection<{
        id: string;
        deviceId: string;
        scope: string[];
        expiresAt: Date;
        revokedAt: Date | null;
        createdAt: Date;
      }>("share_links")
      .find(filter)
      .sort({ createdAt: -1 })
      .limit(25)
      .toArray();

    return NextResponse.json(
      {
        shareLinks: rows.map((l) => ({
          id: l.id,
          device_id: l.deviceId,
          scope: l.scope,
          expires_at: l.expiresAt.toISOString(),
          revoked_at: l.revokedAt ? l.revokedAt.toISOString() : null,
          created_at: l.createdAt.toISOString()
        }))
      },
      { headers: { "x-request-id": requestId } }
    );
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

    const created = await createShareLinkInMongo({
      db,
      actorId: actor.id,
      actorRole: actor.role,
      rawInput: body,
      requestId
    });

    return NextResponse.json(created, { status: 201, headers: { "x-request-id": requestId } });
  } catch (err) {
    return toErrorResponse(err, requestId);
  }
}

export async function PATCH(req: Request) {
  const requestId = getRequestId(req);
  try {
    const { actor, db } = await requireAuthenticatedActor(req);
    const body = (await req.json().catch(() => null)) as { linkId?: string; action?: string } | null;
    if (!body?.linkId || body.action !== "revoke") {
      throw new AppError(ERROR_CODES.VALIDATION_ERROR, "linkId and action='revoke' are required.", 400);
    }

    const link = await db
      .collection<{ id: string; deviceId: string; revokedAt: Date | null }>("share_links")
      .findOne({ id: body.linkId, revokedAt: null });

    if (
      !link ||
      (actor.role !== "platform_admin" &&
        !(await isCurrentDeviceOwner(db, link.deviceId, actor.id)))
    ) {
      throw new AppError(ERROR_CODES.NOT_FOUND_OR_DENIED, "Share link not found.", 404);
    }

    const now = new Date();
    await db
      .collection("share_links")
      .updateOne({ id: link.id, revokedAt: null }, { $set: { revokedAt: now } });

    await writeAuditLog(db, {
      actorId: actor.id,
      actorRole: actor.role,
      action: "share_link.revoked",
      targetType: "share_link",
      targetId: link.id,
      requestId,
      metadata: {}
    });

    return NextResponse.json(
      { id: link.id, revoked_at: now.toISOString() },
      { headers: { "x-request-id": requestId } }
    );
  } catch (err) {
    return toErrorResponse(err, requestId);
  }
}
