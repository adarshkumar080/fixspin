import { NextResponse } from "next/server";
import { AppError, ERROR_CODES } from "@fixspin/shared";
import {
  getRequestId,
  requireAuthenticatedActor,
  toErrorResponse
} from "@/lib/request-context";
import { canViewRepairJob, getActiveUserBusinessIds } from "@/lib/db/permissions";
import { createRepairJobInMongo } from "@/lib/services/repair-service";

export async function GET(req: Request) {
  const requestId = getRequestId(req);
  try {
    const { actor, db } = await requireAuthenticatedActor(req);
    const url = new URL(req.url);
    const cursor = url.searchParams.get("cursor");
    const limit = Math.min(Math.max(Number(url.searchParams.get("limit") ?? 20), 1), 50);

    const filter: Record<string, unknown> = {};
    if (cursor) {
      const d = new Date(cursor);
      if (!Number.isNaN(d.getTime())) filter.createdAt = { $lt: d };
    }

    if (actor.role !== "platform_admin") {
      const now = new Date();
      const [owned, bizIds, userGrants] = await Promise.all([
        db
          .collection<{ deviceId: string }>("device_ownerships")
          .find({ ownerId: actor.id, endedAt: null })
          .toArray(),
        getActiveUserBusinessIds(db, actor.id),
        db
          .collection<{ deviceId: string }>("access_grants")
          .find({
            granteeType: "user",
            granteeId: actor.id,
            revokedAt: null,
            expiresAt: { $gt: now },
            scope: "view_repairs"
          })
          .toArray()
      ]);

      const bizGrants =
        bizIds.length > 0
          ? await db
              .collection<{ deviceId: string }>("access_grants")
              .find({
                granteeType: "business",
                granteeId: { $in: bizIds },
                revokedAt: null,
                expiresAt: { $gt: now },
                scope: "view_repairs"
              })
              .toArray()
          : [];

      const deviceIds = [
        ...new Set([
          ...owned.map((o) => o.deviceId),
          ...userGrants.map((g) => g.deviceId),
          ...bizGrants.map((g) => g.deviceId)
        ])
      ];

      filter.$or = [
        { technicianId: actor.id },
        { customerId: actor.id },
        ...(deviceIds.length ? [{ deviceId: { $in: deviceIds } }] : []),
        ...(bizIds.length ? [{ businessId: { $in: bizIds } }] : [])
      ];
    }

    const candidates = await db
      .collection<{
        id: string;
        deviceId: string;
        customerId: string;
        technicianId: string | null;
        businessId: string | null;
        status: string;
        intakeNotes: string;
        createdAt: Date;
        updatedAt: Date;
      }>("repair_jobs")
      .find(filter)
      .sort({ createdAt: -1 })
      .limit((limit + 1) * 2)
      .toArray();

    const authorized = [];
    for (const j of candidates) {
      if (await canViewRepairJob(db, j, actor.id, actor.role)) {
        authorized.push(j);
        if (authorized.length >= limit + 1) break;
      }
    }

    const hasMore = authorized.length > limit;
    const slice = hasMore ? authorized.slice(0, limit) : authorized;
    const devIds = [...new Set(slice.map((j) => j.deviceId))];
    const devices =
      devIds.length > 0
        ? await db
            .collection<{ id: string; fixspinId: string; brand: string; model: string }>("devices")
            .find({ id: { $in: devIds } })
            .toArray()
        : [];
    const deviceMap = new Map(devices.map((d) => [d.id, d]));

    const items = slice.map((j) => {
      const d = deviceMap.get(j.deviceId);
      return {
        id: j.id,
        device_id: j.deviceId,
        customer_id: j.customerId,
        technician_id: j.technicianId,
        business_id: j.businessId,
        status: j.status,
        intake_notes: j.intakeNotes,
        created_at: j.createdAt.toISOString(),
        updated_at: j.updatedAt.toISOString(),
        devices: d ? { fixspin_id: d.fixspinId, brand: d.brand, model: d.model } : null
      };
    });

    const last = slice[slice.length - 1];
    const nextCursor = hasMore && last ? last.createdAt.toISOString() : null;

    return NextResponse.json({ items, nextCursor }, { headers: { "x-request-id": requestId } });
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

    const result = await createRepairJobInMongo({
      db,
      actorId: actor.id,
      actorRole: actor.role,
      rawInput: body,
      idempotencyKey: req.headers.get("idempotency-key"),
      requestId
    });

    return NextResponse.json(result.body, {
      status: result.statusCode,
      headers: {
        "x-request-id": requestId,
        ...(result.replayed ? { "x-idempotent-replayed": "true" } : {})
      }
    });
  } catch (err) {
    return toErrorResponse(err, requestId);
  }
}
