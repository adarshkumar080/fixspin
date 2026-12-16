import { NextResponse } from "next/server";
import { AppError, ERROR_CODES } from "@fixspin/shared";
import { getPublicConfig } from "@/lib/env";
import { getRequestId, requireAuthenticatedActor, toErrorResponse } from "@/lib/request-context";

export async function POST(req: Request) {
  const requestId = getRequestId(req);
  try {
    const { actor, supabase } = await requireAuthenticatedActor();
    const { data: userData, error: userError } = await supabase.auth.getUser();
    const metadata = userData.user?.user_metadata;
    if (userError || !metadata || metadata.account_type !== "shop_owner") {
      throw new AppError(ERROR_CODES.FORBIDDEN, "Shop owner onboarding is not available.", 403);
    }

    const name = typeof metadata.pending_shop_name === "string" ? metadata.pending_shop_name.trim() : "";
    const city = typeof metadata.pending_shop_city === "string" ? metadata.pending_shop_city.trim() : "";
    if (name.length < 2 || name.length > 120 || city.length > 120) {
      throw new AppError(ERROR_CODES.VALIDATION_ERROR, "Shop details are invalid.", 400);
    }

    const { data: businessId, error } = await supabase.rpc("onboard_shop_account_tx", {
      p_actor_id: actor.id,
      p_name: name,
      p_city: city || null,
      p_region_code: getPublicConfig().region,
      p_request_id: requestId
    });
    if (error || !businessId) {
      throw new AppError(ERROR_CODES.CONFLICT, "Unable to complete shop account setup.", 409);
    }

    return NextResponse.json(
      { businessId },
      { status: 201, headers: { "x-request-id": requestId } }
    );
  } catch (err) {
    return toErrorResponse(err, requestId);
  }
}
