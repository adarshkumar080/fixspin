import { NextResponse } from "next/server";
import { AppError, ERROR_CODES } from "@fixspin/shared";
import {
  getRequestId,
  requireAuthenticatedActor,
  toErrorResponse
} from "@/lib/request-context";

export async function GET(req: Request) {
  const requestId = getRequestId(req);
  try {
    const { actor, supabase } = await requireAuthenticatedActor();

    const [{ data: notifications, error }, { data: warranties }] = await Promise.all([
      supabase
        .from("notifications")
        .select("id, event_type, title, body, target_url, read_at, created_at")
        .eq("user_id", actor.id)
        .order("created_at", { ascending: false })
        .limit(30),
      supabase
        .from("repair_warranties")
        .select(
          "id, coverage_summary, ends_at, repair_records(device_id, summary, devices(fixspin_id, brand, model))"
        )
        .gte("ends_at", new Date().toISOString())
        .lte("ends_at", new Date(Date.now() + 30 * 86_400_000).toISOString())
        .order("ends_at", { ascending: true })
        .limit(20)
    ]);

    if (error) {
      throw new AppError(ERROR_CODES.INTERNAL_ERROR, "Unable to load notifications.", 500);
    }

    return NextResponse.json(
      {
        notifications: notifications ?? [],
        expiringWarranties: warranties ?? []
      },
      { headers: { "x-request-id": requestId } }
    );
  } catch (err) {
    return toErrorResponse(err, requestId);
  }
}

export async function PATCH(req: Request) {
  const requestId = getRequestId(req);
  try {
    const { actor, supabase } = await requireAuthenticatedActor();
    const body = (await req.json().catch(() => null)) as { notificationId?: string } | null;
    if (!body?.notificationId) {
      throw new AppError(ERROR_CODES.VALIDATION_ERROR, "notificationId is required.", 400);
    }

    const { data, error } = await supabase
      .from("notifications")
      .update({ read_at: new Date().toISOString() })
      .eq("id", body.notificationId)
      .eq("user_id", actor.id)
      .select("id, read_at")
      .maybeSingle();

    if (error || !data) {
      throw new AppError(ERROR_CODES.NOT_FOUND_OR_DENIED, "Notification not found.", 404);
    }

    return NextResponse.json(data, { headers: { "x-request-id": requestId } });
  } catch (err) {
    return toErrorResponse(err, requestId);
  }
}
