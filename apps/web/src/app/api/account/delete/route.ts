import { NextResponse } from "next/server";
import { AppError, ERROR_CODES } from "@fixspin/shared";
import {
  getRequestId,
  requireAuthenticatedActor,
  toErrorResponse
} from "@/lib/request-context";
import { clearSessionCookie } from "@/lib/auth/session";
import { anonymizeAccountInMongo } from "@/lib/services/account-service";

export async function POST(req: Request) {
  const requestId = getRequestId(req);
  try {
    const { actor, db } = await requireAuthenticatedActor(req);
    const body = (await req.json().catch(() => null)) as { confirmPhrase?: string } | null;

    if (body?.confirmPhrase?.trim() !== "DELETE MY ACCOUNT") {
      throw new AppError(
        ERROR_CODES.VALIDATION_ERROR,
        "Please type DELETE MY ACCOUNT to confirm account anonymization.",
        400
      );
    }

    const result = await anonymizeAccountInMongo({
      db,
      actorId: actor.id,
      requestId
    });
    await clearSessionCookie();

    return NextResponse.json(result, { headers: { "x-request-id": requestId } });
  } catch (err) {
    return toErrorResponse(err, requestId);
  }
}
