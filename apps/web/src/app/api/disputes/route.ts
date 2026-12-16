import { NextResponse } from "next/server";
import { AppError, ERROR_CODES } from "@fixspin/shared";
import {
  getRequestId,
  requireAuthenticatedActor,
  toErrorResponse
} from "@/lib/request-context";
import { getSupabaseAdminClient } from "@/lib/supabase/admin";
import {
  openDisputeViaSupabase,
  resolveDisputeViaSupabase
} from "@/lib/services/repair-service";

export async function GET(req: Request) {
  const requestId = getRequestId(req);
  try {
    const { supabase } = await requireAuthenticatedActor();
    const url = new URL(req.url);
    const limit = Math.min(Math.max(Number(url.searchParams.get("limit") ?? 25), 1), 50);

    const { data, error } = await supabase
      .from("disputes")
      .select("*, devices(fixspin_id, brand, model)")
      .order("created_at", { ascending: false })
      .limit(limit);

    if (error) {
      throw new AppError(ERROR_CODES.INTERNAL_ERROR, "Unable to load disputes.", 500);
    }

    return NextResponse.json({ disputes: data ?? [] }, { headers: { "x-request-id": requestId } });
  } catch (err) {
    return toErrorResponse(err, requestId);
  }
}

export async function POST(req: Request) {
  const requestId = getRequestId(req);
  try {
    const { actor, supabase } = await requireAuthenticatedActor();
    const body = await req.json().catch(() => null);
    if (!body || typeof body !== "object") {
      throw new AppError(ERROR_CODES.VALIDATION_ERROR, "Invalid JSON request body.", 400);
    }

    const admin = getSupabaseAdminClient();
    const res = await openDisputeViaSupabase({
      supabase,
      admin,
      actorId: actor.id,
      actorRole: actor.role,
      rawInput: body,
      requestId
    });

    return NextResponse.json(res, { status: 201, headers: { "x-request-id": requestId } });
  } catch (err) {
    return toErrorResponse(err, requestId);
  }
}

export async function PATCH(req: Request) {
  const requestId = getRequestId(req);
  try {
    const { actor, supabase } = await requireAuthenticatedActor();
    const body = (await req.json().catch(() => null)) as {
      disputeId?: string;
      status?: string;
      resolutionNotes?: string;
    } | null;

    if (!body?.disputeId) {
      throw new AppError(ERROR_CODES.VALIDATION_ERROR, "disputeId is required.", 400);
    }

    const admin = getSupabaseAdminClient();
    const res = await resolveDisputeViaSupabase({
      supabase,
      admin,
      actorId: actor.id,
      actorRole: actor.role,
      disputeId: body.disputeId,
      rawInput: {
        status: body.status,
        resolutionNotes: body.resolutionNotes
      },
      requestId
    });

    return NextResponse.json({ dispute: res }, { headers: { "x-request-id": requestId } });
  } catch (err) {
    return toErrorResponse(err, requestId);
  }
}
