import { NextResponse } from "next/server";
import { AppError, ERROR_CODES } from "@fixspin/shared";
import {
  getRequestId,
  requireAuthenticatedActor,
  toErrorResponse
} from "@/lib/request-context";
import { getSupabaseAdminClient } from "@/lib/supabase/admin";
import { issueAccessCode } from "@/lib/services/access-service";

export async function POST(req: Request) {
  const requestId = getRequestId(req);
  try {
    const { actor, supabase } = await requireAuthenticatedActor();
    const body = await req.json().catch(() => null);
    if (!body || typeof body !== "object") {
      throw new AppError(ERROR_CODES.VALIDATION_ERROR, "Invalid JSON request body.", 400);
    }

    const admin = getSupabaseAdminClient();
    const created = await issueAccessCode({
      supabase,
      admin,
      actorId: actor.id,
      actorRole: actor.role,
      rawInput: body,
      requestId
    });

    return NextResponse.json(created, { status: 201, headers: { "x-request-id": requestId } });
  } catch (err) {
    return toErrorResponse(err, requestId);
  }
}

export async function DELETE(req: Request) {
  const requestId = getRequestId(req);
  try {
    const { supabase } = await requireAuthenticatedActor();
    const url = new URL(req.url);
    const codeId = url.searchParams.get("id")?.trim();
    if (!codeId) {
      throw new AppError(ERROR_CODES.VALIDATION_ERROR, "Access code ID is required.", 400);
    }

    const { data, error } = await supabase
      .from("access_codes")
      .update({ revoked_at: new Date().toISOString() })
      .eq("id", codeId)
      .is("revoked_at", null)
      .select("id")
      .maybeSingle();

    if (error || !data) {
      throw new AppError(ERROR_CODES.NOT_FOUND_OR_DENIED, "Not found or access not granted.", 404);
    }

    return NextResponse.json({ revoked: true, id: data.id }, { headers: { "x-request-id": requestId } });
  } catch (err) {
    return toErrorResponse(err, requestId);
  }
}
