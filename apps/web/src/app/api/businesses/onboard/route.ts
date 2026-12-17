import { NextResponse } from "next/server";
import { z } from "zod";
import { AppError, ERROR_CODES } from "@fixspin/shared";
import { getPublicConfig } from "@/lib/env";
import { getRequestId, requireAuthenticatedActor, toErrorResponse } from "@/lib/request-context";
import { onboardShopAccount } from "@/lib/services/business-service";

const OnboardSchema = z.object({
  name: z.string().trim().min(2).max(120),
  city: z.string().trim().max(120).optional()
});

export async function POST(req: Request) {
  const requestId = getRequestId(req);
  try {
    const { actor, db } = await requireAuthenticatedActor(req);
    const parsed = OnboardSchema.safeParse(await req.json().catch(() => null));
    if (!parsed.success) {
      throw new AppError(ERROR_CODES.VALIDATION_ERROR, "Shop details are invalid.", 400);
    }

    const businessId = await onboardShopAccount({
      db,
      actorId: actor.id,
      name: parsed.data.name,
      city: parsed.data.city ?? null,
      regionCode: getPublicConfig().region,
      requestId
    });

    return NextResponse.json(
      { businessId },
      { status: 201, headers: { "x-request-id": requestId } }
    );
  } catch (err) {
    return toErrorResponse(err, requestId);
  }
}
