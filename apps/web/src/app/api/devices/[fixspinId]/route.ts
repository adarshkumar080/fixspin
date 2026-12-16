import { NextResponse } from "next/server";
import { AppError, ERROR_CODES } from "@fixspin/shared";
import {
  getRequestId,
  requireAuthenticatedActor,
  toErrorResponse
} from "@/lib/request-context";
import { getSupabaseAdminClient } from "@/lib/supabase/admin";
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
    const { actor, supabase } = await requireAuthenticatedActor();
    const url = new URL(req.url);
    const adminReason = url.searchParams.get("reason") ?? undefined;
    const admin = actor.role === "platform_admin" ? getSupabaseAdminClient() : null;

    const passport = await getDevicePassportByFixSpinId({
      supabase,
      admin,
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
    const { supabase } = await requireAuthenticatedActor();
    const body = await req.json().catch(() => null);
    if (!body || typeof body !== "object") {
      throw new AppError(ERROR_CODES.VALIDATION_ERROR, "Invalid JSON request body.", 400);
    }

    const updated = await updateOwnedDevice({
      supabase,
      rawFixSpinId: fixspinId,
      rawInput: body
    });

    return NextResponse.json(updated, { headers: { "x-request-id": requestId } });
  } catch (err) {
    return toErrorResponse(err, requestId);
  }
}
