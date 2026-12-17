import { NextResponse } from "next/server";
import { AppError, ERROR_CODES } from "@fixspin/shared";
import {
  getRequestId,
  requireAuthenticatedActor,
  toErrorResponse
} from "@/lib/request-context";
import { getActiveUserBusinessIds } from "@/lib/db/permissions";
import { createBusiness } from "@/lib/services/business-service";

export async function GET(req: Request) {
  const requestId = getRequestId(req);
  try {
    const { actor, db } = await requireAuthenticatedActor(req);
    const filter: Record<string, unknown> = {};
    if (actor.role !== "platform_admin") {
      const bizIds = await getActiveUserBusinessIds(db, actor.id);
      filter.$or = [{ createdBy: actor.id }, ...(bizIds.length ? [{ id: { $in: bizIds } }] : [])];
    }

    const rows = await db
      .collection<{
        id: string;
        name: string;
        city: string | null;
        regionCode: string;
        status: string;
        createdAt: Date;
      }>("businesses")
      .find(filter)
      .sort({ createdAt: -1 })
      .limit(25)
      .toArray();

    return NextResponse.json(
      {
        businesses: rows.map((b) => ({
          id: b.id,
          name: b.name,
          city: b.city,
          region_code: b.regionCode,
          status: b.status,
          created_at: b.createdAt.toISOString()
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

    const result = await createBusiness({
      db,
      actorId: actor.id,
      actorRole: actor.role,
      rawInput: body,
      requestId
    });

    return NextResponse.json(result, { status: 201, headers: { "x-request-id": requestId } });
  } catch (err) {
    return toErrorResponse(err, requestId);
  }
}
