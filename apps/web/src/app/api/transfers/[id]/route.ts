import { NextResponse } from "next/server";
import { AppError, ERROR_CODES } from "@fixspin/shared";
import {
  getRequestId,
  requireAuthenticatedActor,
  toErrorResponse
} from "@/lib/request-context";
import { getSupabaseAdminClient } from "@/lib/supabase/admin";
import { handleTransferActionViaSupabase } from "@/lib/services/transfer-service";

export async function POST(
  req: Request,
  context: { params: Promise<{ id: string }> }
) {
  const requestId = getRequestId(req);
  try {
    const { id } = await context.params;
    const { actor, supabase } = await requireAuthenticatedActor();
    const {
      data: { user }
    } = await supabase.auth.getUser();
    const body = await req.json().catch(() => null);
    if (!body || typeof body !== "object") {
      throw new AppError(ERROR_CODES.VALIDATION_ERROR, "Invalid JSON request body.", 400);
    }

    const admin = getSupabaseAdminClient();
    const res = await handleTransferActionViaSupabase({
      admin,
      actorId: actor.id,
      actorEmail: user?.email ?? "",
      transferId: id,
      rawInput: body,
      requestId
    });

    return NextResponse.json(res, { headers: { "x-request-id": requestId } });
  } catch (err) {
    return toErrorResponse(err, requestId);
  }
}
