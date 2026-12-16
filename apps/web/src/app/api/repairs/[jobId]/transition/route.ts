import { NextResponse } from "next/server";
import { AppError, ERROR_CODES } from "@fixspin/shared";
import {
  getRequestId,
  requireAuthenticatedActor,
  toErrorResponse
} from "@/lib/request-context";
import { getSupabaseAdminClient } from "@/lib/supabase/admin";
import { transitionRepairJobViaSupabase } from "@/lib/services/repair-service";

export async function POST(
  req: Request,
  context: { params: Promise<{ jobId: string }> }
) {
  const requestId = getRequestId(req);
  try {
    const { jobId } = await context.params;
    const { actor } = await requireAuthenticatedActor();
    const body = (await req.json().catch(() => null)) as {
      action?: string;
      payload?: unknown;
    } | null;

    if (!body?.action) {
      throw new AppError(ERROR_CODES.VALIDATION_ERROR, "Repair action is required.", 400);
    }

    const admin = getSupabaseAdminClient();
    const result = await transitionRepairJobViaSupabase({
      admin,
      actorId: actor.id,
      jobId,
      action: body.action,
      rawPayload: body.payload ?? {},
      requestId
    });

    return NextResponse.json(result, { headers: { "x-request-id": requestId } });
  } catch (err) {
    return toErrorResponse(err, requestId);
  }
}
