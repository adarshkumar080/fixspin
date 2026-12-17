import { NextResponse } from "next/server";
import { AppError, ERROR_CODES } from "@fixspin/shared";
import {
  getClientIp,
  getRequestId,
  requireAuthenticatedActor,
  toErrorResponse
} from "@/lib/request-context";
import { enforceRateLimit } from "@/lib/rate-limit";
import { listMyDevices, registerDeviceInMongo } from "@/lib/services/device-service";

export async function GET(req: Request) {
  const requestId = getRequestId(req);
  try {
    const { actor, db } = await requireAuthenticatedActor(req);
    const url = new URL(req.url);
    const cursor = url.searchParams.get("cursor");
    const limitParam = url.searchParams.get("limit");
    const limit = limitParam ? Number.parseInt(limitParam, 10) : 20;

    const result = await listMyDevices({
      db,
      actorId: actor.id,
      cursor,
      limit: Number.isFinite(limit) ? limit : 20
    });

    return NextResponse.json(result, { headers: { "x-request-id": requestId } });
  } catch (err) {
    return toErrorResponse(err, requestId);
  }
}

export async function POST(req: Request) {
  const requestId = getRequestId(req);
  try {
    const { actor, db } = await requireAuthenticatedActor(req);
    await enforceRateLimit({
      key: `register-device:${actor.id}:${getClientIp(req)}`,
      limit: 20,
      windowSeconds: 60
    });

    const body = await req.json().catch(() => null);
    if (!body || typeof body !== "object") {
      throw new AppError(ERROR_CODES.VALIDATION_ERROR, "Invalid JSON request body.", 400);
    }

    const idempotencyKey = req.headers.get("idempotency-key");
    const result = await registerDeviceInMongo({
      db,
      actorId: actor.id,
      actorRole: actor.role,
      rawInput: body,
      idempotencyKey,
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
