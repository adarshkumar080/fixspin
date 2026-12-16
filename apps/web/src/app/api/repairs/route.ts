import { NextResponse } from "next/server";
import { AppError, ERROR_CODES } from "@fixspin/shared";
import {
  getRequestId,
  requireAuthenticatedActor,
  toErrorResponse
} from "@/lib/request-context";
import { getSupabaseAdminClient } from "@/lib/supabase/admin";
import { createRepairJobViaSupabase } from "@/lib/services/repair-service";

export async function GET(req: Request) {
  const requestId = getRequestId(req);
  try {
    const { supabase } = await requireAuthenticatedActor();
    const url = new URL(req.url);
    const cursor = url.searchParams.get("cursor");
    const limit = Math.min(Math.max(Number(url.searchParams.get("limit") ?? 20), 1), 50);

    let query = supabase
      .from("repair_jobs")
      .select(
        "id, device_id, customer_id, technician_id, business_id, status, intake_notes, created_at, updated_at, devices(fixspin_id, brand, model)"
      )
      .order("created_at", { ascending: false })
      .limit(limit + 1);

    if (cursor) {
      query = query.lt("created_at", cursor);
    }

    const { data, error } = await query;
    if (error) {
      throw new AppError(ERROR_CODES.INTERNAL_ERROR, "Unable to load repair jobs.", 500);
    }

    const rows = data ?? [];
    const hasMore = rows.length > limit;
    const items = hasMore ? rows.slice(0, limit) : rows;
    const nextCursor = hasMore ? ((items[items.length - 1]?.created_at as string) ?? null) : null;

    return NextResponse.json({ items, nextCursor }, { headers: { "x-request-id": requestId } });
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
    const result = await createRepairJobViaSupabase({
      admin,
      actorId: actor.id,
      rawInput: body,
      idempotencyKey: req.headers.get("idempotency-key"),
      requestId
    });

    return NextResponse.json(result.body, {
      status: result.statusCode,
      headers: {
        "x-request-id": requestId,
        ...(result.replayed ? { "x-idempotent-replayed": "true" } : {})
      }
    });
  } catch (err) {
    return toErrorResponse(err, requestId);
  }
}
