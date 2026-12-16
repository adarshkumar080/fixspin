import { NextResponse } from "next/server";
import { getClientIp, getRequestId, toErrorResponse } from "@/lib/request-context";
import { enforceRateLimit } from "@/lib/rate-limit";
import { getSupabaseAdminClient } from "@/lib/supabase/admin";
import { resolveShareLinkViaSupabase } from "@/lib/services/transfer-service";

export async function GET(
  req: Request,
  context: { params: Promise<{ token: string }> }
) {
  const requestId = getRequestId(req);
  try {
    await enforceRateLimit({
      key: `share-resolve:${getClientIp(req)}`,
      limit: 30,
      windowSeconds: 300
    });

    const { token } = await context.params;
    const admin = getSupabaseAdminClient();
    const passport = await resolveShareLinkViaSupabase({
      admin,
      rawToken: decodeURIComponent(token)
    });

    return NextResponse.json({ passport }, { headers: { "x-request-id": requestId } });
  } catch (err) {
    return toErrorResponse(err, requestId);
  }
}
