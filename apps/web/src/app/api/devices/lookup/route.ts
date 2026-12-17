import { NextResponse } from "next/server";
import { AppError, ERROR_CODES } from "@fixspin/shared";
import {
  getClientIp,
  getRequestId,
  requireAuthenticatedActor,
  toErrorResponse
} from "@/lib/request-context";
import { enforceRateLimit } from "@/lib/rate-limit";
import { lookupDeviceInMongo } from "@/lib/services/access-service";

export async function POST(req: Request) {
  const requestId = getRequestId(req);
  try {
    const { actor, db } = await requireAuthenticatedActor(req);
    const ip = getClientIp(req);

    await enforceRateLimit({
      key: `lookup:user:${actor.id}`,
      limit: 10,
      windowSeconds: 300
    });
    await enforceRateLimit({
      key: `lookup:ip:${ip}`,
      limit: 20,
      windowSeconds: 300
    });

    const body = await req.json().catch(() => null);
    if (!body || typeof body !== "object") {
      throw new AppError(ERROR_CODES.NOT_FOUND_OR_DENIED, "Not found or access not granted.", 404);
    }

    const result = await lookupDeviceInMongo({
      db,
      actorId: actor.id,
      rawInput: body,
      requestId
    });

    return NextResponse.json(result, { headers: { "x-request-id": requestId } });
  } catch (err) {
    return toErrorResponse(err, requestId);
  }
}
