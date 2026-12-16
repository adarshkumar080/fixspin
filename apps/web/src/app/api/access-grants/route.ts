import { NextResponse } from "next/server";
import { AppError, ERROR_CODES } from "@fixspin/shared";
import {
  getRequestId,
  requireAuthenticatedActor,
  toErrorResponse
} from "@/lib/request-context";
import { getSupabaseAdminClient } from "@/lib/supabase/admin";
import { revokeAccessGrant } from "@/lib/services/access-service";

export async function GET(req: Request) {
  const requestId = getRequestId(req);
  try {
    const { supabase } = await requireAuthenticatedActor();
    const url = new URL(req.url);
    const deviceId = url.searchParams.get("deviceId")?.trim();
    const limit = Math.min(Math.max(Number(url.searchParams.get("limit") ?? 25), 1), 50);

    let query = supabase
      .from("access_grants")
      .select("id, device_id, grantee_type, grantee_id, scope, expires_at, revoked_at, created_at")
      .order("created_at", { ascending: false })
      .limit(limit);

    if (deviceId) {
      query = query.eq("device_id", deviceId);
    }

    const { data, error } = await query;
    if (error) {
      throw new AppError(ERROR_CODES.INTERNAL_ERROR, "Unable to load access grants.", 500);
    }

    return NextResponse.json({ grants: data ?? [] }, { headers: { "x-request-id": requestId } });
  } catch (err) {
    return toErrorResponse(err, requestId);
  }
}

export async function PATCH(req: Request) {
  const requestId = getRequestId(req);
  try {
    const { actor, supabase } = await requireAuthenticatedActor();
    const body = (await req.json().catch(() => null)) as { grantId?: string; action?: string } | null;
    if (!body?.grantId || body.action !== "revoke") {
      throw new AppError(ERROR_CODES.VALIDATION_ERROR, "grantId and action='revoke' are required.", 400);
    }

    const admin = getSupabaseAdminClient();
    const res = await revokeAccessGrant({
      supabase,
      admin,
      actorId: actor.id,
      actorRole: actor.role,
      grantId: body.grantId,
      requestId
    });

    return NextResponse.json(res, { headers: { "x-request-id": requestId } });
  } catch (err) {
    return toErrorResponse(err, requestId);
  }
}
