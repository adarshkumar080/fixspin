import { NextResponse } from "next/server";
import { AppError, ERROR_CODES } from "@fixspin/shared";
import {
  getRequestId,
  requireAuthenticatedActor,
  toErrorResponse
} from "@/lib/request-context";
import { getSupabaseAdminClient } from "@/lib/supabase/admin";
import {
  inviteBusinessMember,
  updateBusinessMemberStatus
} from "@/lib/services/business-service";

export async function POST(
  req: Request,
  context: { params: Promise<{ businessId: string }> }
) {
  const requestId = getRequestId(req);
  try {
    const { businessId } = await context.params;
    const { actor, supabase } = await requireAuthenticatedActor();
    const body = (await req.json().catch(() => null)) as Record<string, unknown> | null;
    if (!body) {
      throw new AppError(ERROR_CODES.VALIDATION_ERROR, "Invalid JSON request body.", 400);
    }

    const admin = getSupabaseAdminClient();
    const result = await inviteBusinessMember({
      supabase,
      admin,
      actorId: actor.id,
      actorRole: actor.role,
      rawInput: { ...body, businessId },
      requestId
    });

    return NextResponse.json(result, { status: 201, headers: { "x-request-id": requestId } });
  } catch (err) {
    return toErrorResponse(err, requestId);
  }
}

export async function PATCH(req: Request) {
  const requestId = getRequestId(req);
  try {
    const { actor, supabase } = await requireAuthenticatedActor();
    const body = await req.json().catch(() => null);
    if (!body || typeof body !== "object") {
      throw new AppError(ERROR_CODES.VALIDATION_ERROR, "Invalid JSON request body.", 400);
    }

    const admin = getSupabaseAdminClient();
    const result = await updateBusinessMemberStatus({
      supabase,
      admin,
      actorId: actor.id,
      actorRole: actor.role,
      rawInput: body,
      requestId
    });

    return NextResponse.json(result, { headers: { "x-request-id": requestId } });
  } catch (err) {
    return toErrorResponse(err, requestId);
  }
}
