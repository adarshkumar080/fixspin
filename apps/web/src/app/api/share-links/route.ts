import { NextResponse } from "next/server";
import { AppError, ERROR_CODES } from "@fixspin/shared";
import {
  getRequestId,
  requireAuthenticatedActor,
  toErrorResponse
} from "@/lib/request-context";
import { getSupabaseAdminClient } from "@/lib/supabase/admin";
import { createShareLinkViaSupabase } from "@/lib/services/transfer-service";

export async function GET(req: Request) {
  const requestId = getRequestId(req);
  try {
    const { supabase } = await requireAuthenticatedActor();
    const url = new URL(req.url);
    const deviceId = url.searchParams.get("deviceId")?.trim();

    let query = supabase
      .from("share_links")
      .select("id, device_id, scope, expires_at, revoked_at, created_at")
      .order("created_at", { ascending: false })
      .limit(25);
    if (deviceId) query = query.eq("device_id", deviceId);

    const { data, error } = await query;
    if (error) {
      throw new AppError(ERROR_CODES.INTERNAL_ERROR, "Unable to load share links.", 500);
    }
    return NextResponse.json({ shareLinks: data ?? [] }, { headers: { "x-request-id": requestId } });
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
    const created = await createShareLinkViaSupabase({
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

export async function PATCH(req: Request) {
  const requestId = getRequestId(req);
  try {
    const { actor, supabase } = await requireAuthenticatedActor();
    const body = (await req.json().catch(() => null)) as { linkId?: string; action?: string } | null;
    if (!body?.linkId || body.action !== "revoke") {
      throw new AppError(ERROR_CODES.VALIDATION_ERROR, "linkId and action='revoke' are required.", 400);
    }

    const nowIso = new Date().toISOString();
    const { data, error } = await supabase
      .from("share_links")
      .update({ revoked_at: nowIso })
      .eq("id", body.linkId)
      .is("revoked_at", null)
      .select("id, revoked_at")
      .maybeSingle();

    if (error || !data) {
      throw new AppError(ERROR_CODES.NOT_FOUND_OR_DENIED, "Share link not found.", 404);
    }

    const admin = getSupabaseAdminClient();
    await admin.rpc("write_audit_log", {
      p_actor_id: actor.id,
      p_actor_role: actor.role,
      p_action: "share_link.revoked",
      p_target_type: "share_link",
      p_target_id: data.id as string,
      p_request_id: requestId,
      p_metadata: {}
    });

    return NextResponse.json(data, { headers: { "x-request-id": requestId } });
  } catch (err) {
    return toErrorResponse(err, requestId);
  }
}
