import { NextResponse } from "next/server";
import { AppError, ERROR_CODES } from "@fixspin/shared";
import {
  getRequestId,
  requireAuthenticatedActor,
  toErrorResponse
} from "@/lib/request-context";
import { getSupabaseAdminClient } from "@/lib/supabase/admin";

export async function POST(req: Request) {
  const requestId = getRequestId(req);
  try {
    const { actor, supabase } = await requireAuthenticatedActor();
    const body = (await req.json().catch(() => null)) as { confirmPhrase?: string } | null;

    if (body?.confirmPhrase?.trim() !== "DELETE MY ACCOUNT") {
      throw new AppError(
        ERROR_CODES.VALIDATION_ERROR,
        "Please type DELETE MY ACCOUNT to confirm account anonymization.",
        400
      );
    }

    const admin = getSupabaseAdminClient();
    const { data, error } = await admin.rpc("anonymize_account_tx", {
      p_actor_id: actor.id,
      p_request_id: requestId
    });

    if (error) {
      if (error.code === "23514" || error.message.includes("CONFLICT")) {
        throw new AppError(ERROR_CODES.CONFLICT, error.message, 409);
      }
      throw new AppError(ERROR_CODES.INTERNAL_ERROR, "Unable to anonymize account.", 500);
    }

    await supabase.auth.signOut();

    return NextResponse.json(data, { headers: { "x-request-id": requestId } });
  } catch (err) {
    return toErrorResponse(err, requestId);
  }
}
