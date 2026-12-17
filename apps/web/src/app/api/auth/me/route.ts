import { NextResponse } from "next/server";
import { getRequestId, requireAuthenticatedActor, toErrorResponse } from "@/lib/request-context";

export async function GET(req: Request) {
  const requestId = getRequestId(req);
  try {
    const { actor } = await requireAuthenticatedActor(req);
    return NextResponse.json({ user: actor }, { headers: { "x-request-id": requestId } });
  } catch (err) {
    return toErrorResponse(err, requestId);
  }
}
