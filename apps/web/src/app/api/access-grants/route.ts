import { NextResponse } from "next/server";
import { AppError, ERROR_CODES } from "@fixspin/shared";
import {
  getRequestId,
  requireAuthenticatedActor,
  toErrorResponse
} from "@/lib/request-context";
import { getActiveUserBusinessIds, isCurrentDeviceOwner } from "@/lib/db/permissions";
import { revokeAccessGrant } from "@/lib/services/access-service";

export async function GET(req: Request) {
  const requestId = getRequestId(req);
  try {
    const { actor, db } = await requireAuthenticatedActor(req);
    const url = new URL(req.url);
    const deviceId = url.searchParams.get("deviceId")?.trim();
    const limit = Math.min(Math.max(Number(url.searchParams.get("limit") ?? 25), 1), 50);

    const filter: Record<string, unknown> = {};
    if (deviceId) {
      filter.deviceId = deviceId;
    }

    if (actor.role !== "platform_admin") {
      const owned = await db
        .collection<{ deviceId: string }>("device_ownerships")
        .find({ ownerId: actor.id, endedAt: null })
        .toArray();
      const ownedIds = owned.map((o) => o.deviceId);
      const businessIds = await getActiveUserBusinessIds(db, actor.id);

      const orClauses: Array<Record<string, unknown>> = [
        { granteeType: "user", granteeId: actor.id }
      ];
      if (ownedIds.length > 0) {
        orClauses.push({ deviceId: { $in: ownedIds } });
      }
      if (businessIds.length > 0) {
        orClauses.push({ granteeType: "business", granteeId: { $in: businessIds } });
      }
      filter.$or = orClauses;
    }

    const rows = await db
      .collection<{
        id: string;
        deviceId: string;
        granteeType: string;
        granteeId: string;
        scope: string[];
        expiresAt: Date;
        revokedAt: Date | null;
        createdAt: Date;
      }>("access_grants")
      .find(filter)
      .sort({ createdAt: -1 })
      .limit(limit)
      .toArray();

    // Filter deviceId ownership safely if requested by non-owner without grant
    const grants = [];
    for (const g of rows) {
      if (
        actor.role === "platform_admin" ||
        (g.granteeType === "user" && g.granteeId === actor.id) ||
        g.granteeType === "business" ||
        (await isCurrentDeviceOwner(db, g.deviceId, actor.id))
      ) {
        grants.push({
          id: g.id,
          device_id: g.deviceId,
          grantee_type: g.granteeType,
          grantee_id: g.granteeId,
          scope: g.scope,
          expires_at: g.expiresAt.toISOString(),
          revoked_at: g.revokedAt ? g.revokedAt.toISOString() : null,
          created_at: g.createdAt.toISOString()
        });
      }
    }

    return NextResponse.json({ grants }, { headers: { "x-request-id": requestId } });
  } catch (err) {
    return toErrorResponse(err, requestId);
  }
}

export async function PATCH(req: Request) {
  const requestId = getRequestId(req);
  try {
    const { actor, db } = await requireAuthenticatedActor(req);
    const body = (await req.json().catch(() => null)) as { grantId?: string; action?: string } | null;
    if (!body?.grantId || body.action !== "revoke") {
      throw new AppError(ERROR_CODES.VALIDATION_ERROR, "grantId and action='revoke' are required.", 400);
    }

    const res = await revokeAccessGrant({
      db,
      actorId: actor.id,
      actorRole: actor.role,
      grantId: body.grantId,
      requestId
    });

    return NextResponse.json(res, { headers: { "x-request-id": requestId } });
  } catch (err) {
    return toErrorResponse(err, requestId);
  }
}
