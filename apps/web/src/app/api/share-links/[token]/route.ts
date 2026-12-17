import { NextResponse } from "next/server";
import { AppError, ERROR_CODES } from "@fixspin/shared";
import { getClientIp, getRequestId, toErrorResponse } from "@/lib/request-context";
import { isMongoConfigured } from "@/lib/env";
import { getDb } from "@/lib/db/mongo";
import { enforceRateLimit } from "@/lib/rate-limit";
import { resolveShareLinkInMongo } from "@/lib/services/transfer-service";

export async function GET(
  req: Request,
  context: { params: Promise<{ token: string }> }
) {
  const requestId = getRequestId(req);
  try {
    if (!isMongoConfigured()) {
      throw new AppError(ERROR_CODES.SETUP_REQUIRED, "MongoDB is not configured.", 503);
    }

    await enforceRateLimit({
      key: `share-resolve:${getClientIp(req)}`,
      limit: 30,
      windowSeconds: 300
    });

    const { token } = await context.params;
    const db = await getDb();
    const passport = await resolveShareLinkInMongo({
      db,
      rawToken: decodeURIComponent(token)
    });

    return NextResponse.json({ passport }, { headers: { "x-request-id": requestId } });
  } catch (err) {
    return toErrorResponse(err, requestId);
  }
}
