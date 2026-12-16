import { NextResponse } from "next/server";
import { z } from "zod";
import { AppError, ERROR_CODES } from "@fixspin/shared";
import { getPublicConfig, getServerSecrets } from "@/lib/env";
import { enforceRateLimit } from "@/lib/rate-limit";
import {
  getClientIp,
  getRequestId,
  requireAuthenticatedActor,
  toErrorResponse
} from "@/lib/request-context";
import { getSupabaseAdminClient } from "@/lib/supabase/admin";

const SubscriptionRequestSchema = z.object({
  planCode: z.enum(["technician_pro", "repair_business"]),
  businessId: z.string().uuid().optional()
});

export async function POST(req: Request) {
  const requestId = getRequestId(req);
  try {
    const { actor, supabase } = await requireAuthenticatedActor();
    await enforceRateLimit({
      key: `razorpay-subscription:${actor.id}:${getClientIp(req)}`,
      limit: 5,
      windowSeconds: 60
    });

    const parsedRequest = SubscriptionRequestSchema.safeParse(await req.json().catch(() => null));
    if (!parsedRequest.success) {
      throw new AppError(ERROR_CODES.VALIDATION_ERROR, "Choose a valid paid plan.", 400);
    }
    const { planCode, businessId } = parsedRequest.data;

    let subjectType: "user" | "business" = "user";
    let subjectId = actor.id;
    if (planCode === "technician_pro") {
      if (actor.role !== "technician" && actor.role !== "shop_admin") {
        throw new AppError(ERROR_CODES.FORBIDDEN, "Technician Pro is for technician accounts.", 403);
      }
    } else {
      if (!businessId) {
        throw new AppError(ERROR_CODES.VALIDATION_ERROR, "Choose the shop to subscribe.", 400);
      }
      const { data: membership, error: membershipError } = await supabase
        .from("business_members")
        .select("business_id")
        .eq("user_id", actor.id)
        .eq("business_id", businessId)
        .eq("member_role", "shop_admin")
        .eq("status", "active")
        .maybeSingle();
      if (membershipError || !membership) {
        throw new AppError(ERROR_CODES.FORBIDDEN, "An active shop admin account is required.", 403);
      }
      subjectType = "business";
      subjectId = membership.business_id;
    }

    const cfg = getPublicConfig();
    const secrets = getServerSecrets();
    const planId =
      planCode === "technician_pro"
        ? secrets.razorpayTechnicianPlanId
        : secrets.razorpayBusinessPlanId;
    if (
      !cfg.razorpayKeyId ||
      !secrets.razorpayKeySecret ||
      !secrets.razorpayWebhookSecret ||
      !planId
    ) {
      throw new AppError(
        ERROR_CODES.SETUP_REQUIRED,
        "Razorpay subscription billing is not configured on this server.",
        503
      );
    }

    const admin = getSupabaseAdminClient();
    const { data: existingSubscription, error: existingSubscriptionError } = await admin
      .from("razorpay_subscriptions")
      .select("id")
      .eq("subject_type", subjectType)
      .eq("subject_id", subjectId)
      .eq("plan_code", planCode)
      .not("status", "in", '("cancelled","completed")')
      .limit(1)
      .maybeSingle();
    if (existingSubscriptionError) {
      throw new AppError(ERROR_CODES.INTERNAL_ERROR, "Unable to check subscription status.", 500);
    }
    if (existingSubscription) {
      throw new AppError(
        ERROR_CODES.CONFLICT,
        "A subscription for this plan already exists or is awaiting confirmation.",
        409
      );
    }

    const providerResponse = await fetch("https://api.razorpay.com/v1/subscriptions", {
      method: "POST",
      headers: {
        Authorization: `Basic ${Buffer.from(
          `${cfg.razorpayKeyId}:${secrets.razorpayKeySecret}`
        ).toString("base64")}`,
        "Content-Type": "application/json"
      },
      body: JSON.stringify({
        plan_id: planId,
        total_count: 100,
        quantity: 1,
        customer_notify: 1,
        notes: {
          fixspin_user_id: actor.id,
          subject_type: subjectType,
          subject_id: subjectId,
          plan_code: planCode
        }
      }),
      cache: "no-store"
    });
    const providerResult = (await providerResponse.json().catch(() => null)) as
      | { id?: string; status?: string }
      | null;
    if (!providerResponse.ok || !providerResult?.id) {
      console.error(`[FixSpin] Razorpay subscription creation failed requestId=${requestId}`, {
        status: providerResponse.status
      });
      throw new AppError(ERROR_CODES.INTERNAL_ERROR, "Unable to start Razorpay checkout.", 502);
    }

    const { error: saveError } = await admin.from("razorpay_subscriptions").insert({
      subject_type: subjectType,
      subject_id: subjectId,
      plan_code: planCode,
      razorpay_subscription_id: providerResult.id,
      status: providerResult.status ?? "created"
    });
    if (saveError) {
      const cancelResponse = await fetch(
        `https://api.razorpay.com/v1/subscriptions/${encodeURIComponent(providerResult.id)}/cancel`,
        {
          method: "POST",
          headers: {
            Authorization: `Basic ${Buffer.from(
              `${cfg.razorpayKeyId}:${secrets.razorpayKeySecret}`
            ).toString("base64")}`,
            "Content-Type": "application/json"
          },
          body: JSON.stringify({ cancel_at_cycle_end: 0 }),
          cache: "no-store"
        }
      );
      if (!cancelResponse.ok) {
        console.error(
          `[FixSpin] Unable to cancel untracked Razorpay subscription requestId=${requestId}`
        );
      }
      throw new AppError(ERROR_CODES.INTERNAL_ERROR, "Unable to save the payment session.", 500);
    }

    return NextResponse.json(
      { subscriptionId: providerResult.id, keyId: cfg.razorpayKeyId },
      { status: 201, headers: { "x-request-id": requestId } }
    );
  } catch (err) {
    return toErrorResponse(err, requestId);
  }
}
