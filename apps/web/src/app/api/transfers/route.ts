import { NextResponse } from "next/server";
import { AppError, ERROR_CODES } from "@fixspin/shared";
import {
  getRequestId,
  requireAuthenticatedActor,
  toErrorResponse
} from "@/lib/request-context";
import { getSupabaseAdminClient } from "@/lib/supabase/admin";
import { initiateTransferViaSupabase } from "@/lib/services/transfer-service";

export async function GET(req: Request) {
  const requestId = getRequestId(req);
  try {
    const { supabase } = await requireAuthenticatedActor();
    const { data, error } = await supabase
      .from("ownership_transfers")
      .select("id, device_id, status, expires_at, completed_at, created_at, devices(fixspin_id, brand, model)")
      .order("created_at", { ascending: false })
      .limit(25);

    if (error) {
      throw new AppError(ERROR_CODES.INTERNAL_ERROR, "Unable to load transfers.", 500);
    }

    return NextResponse.json({ transfers: data ?? [] }, { headers: { "x-request-id": requestId } });
  } catch (err) {
    return toErrorResponse(err, requestId);
  }
}

export async function POST(req: Request) {
  const requestId = getRequestId(req);
  try {
    const { actor } = await requireAuthenticatedActor();
    const body = await req.json().catch(() => null);
    if (!body || typeof body !== "object") {
      throw new AppError(ERROR_CODES.VALIDATION_ERROR, "Invalid JSON request body.", 400);
    }

    const admin = getSupabaseAdminClient();
    const res = await initiateTransferViaSupabase({
      admin,
      actorId: actor.id,
      rawInput: body,
      requestId
    });

    return NextResponse.json(res, { status: 201, headers: { "x-request-id": requestId } });
  } catch (err) {
    return toErrorResponse(err, requestId);
  }
}
