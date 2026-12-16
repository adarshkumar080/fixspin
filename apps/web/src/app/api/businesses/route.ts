import { NextResponse } from "next/server";
import { AppError, ERROR_CODES } from "@fixspin/shared";
import {
  getRequestId,
  requireAuthenticatedActor,
  toErrorResponse
} from "@/lib/request-context";
import { getSupabaseAdminClient } from "@/lib/supabase/admin";
import { createBusiness } from "@/lib/services/business-service";

export async function GET(req: Request) {
  const requestId = getRequestId(req);
  try {
    const { supabase } = await requireAuthenticatedActor();
    const { data: businesses, error } = await supabase
      .from("businesses")
      .select("id, name, city, region_code, status, created_at")
      .order("created_at", { ascending: false })
      .limit(25);

    if (error) {
      throw new AppError(ERROR_CODES.INTERNAL_ERROR, "Unable to load businesses.", 500);
    }

    return NextResponse.json({ businesses: businesses ?? [] }, { headers: { "x-request-id": requestId } });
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
    const result = await createBusiness({
      admin,
      actorId: actor.id,
      actorRole: actor.role,
      rawInput: body,
      requestId
    });

    return NextResponse.json(result, { status: 201, headers: { "x-request-id": requestId } });
  } catch (err) {
    return toErrorResponse(err, requestId);
  }
}
