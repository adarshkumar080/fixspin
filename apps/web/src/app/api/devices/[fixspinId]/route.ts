import { NextResponse } from "next/server";
import { AppError, ERROR_CODES } from "@fixspin/shared";
import {
  getRequestId,
  requireAuthenticatedActor,
  toErrorResponse
} from "@/lib/request-context";
import {
  getDevicePassportByFixSpinId,
  updateOwnedDevice
} from "@/lib/services/device-service";

export async function GET(
  req: Request,
  context: { params: Promise<{ fixspinId: string }> }
) {
  const requestId = getRequestId(req);
  try {
    const { fixspinId } = await context.params;
    const { actor, db } = await requireAuthenticatedActor(req);
    const url = new URL(req.url);
    const adminReason = url.searchParams.get("reason") ?? undefined;

    const passport = await getDevicePassportByFixSpinId({
      db,
      actorId: actor.id,
      actorRole: actor.role,
      rawFixSpinId: fixspinId,
      requestId,
      ...(adminReason !== undefined ? { adminReason } : {})
    });

    return NextResponse.json({ device: passport }, { headers: { "x-request-id": requestId } });
  } catch (err) {
    return toErrorResponse(err, requestId);
  }
}

export async function PATCH(
  req: Request,
  context: { params: Promise<{ fixspinId: string }> }
) {
  const requestId = getRequestId(req);
  try {
    const { fixspinId } = await context.params;
    const { actor, db } = await requireAuthenticatedActor(req);
    const body = await req.json().catch(() => null);
    if (!body || typeof body !== "object") {
      throw new AppError(ERROR_CODES.VALIDATION_ERROR, "Invalid JSON request body.", 400);
    }

    const updated = await updateOwnedDevice({
      db,
      actorId: actor.id,
      rawFixSpinId: fixspinId,
      rawInput: body
    });

    return NextResponse.json(updated, { headers: { "x-request-id": requestId } });
  } catch (err) {
    return toErrorResponse(err, requestId);
  }
}
