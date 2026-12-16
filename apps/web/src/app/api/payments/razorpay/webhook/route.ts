import { createHmac, timingSafeEqual } from "node:crypto";
import { NextResponse } from "next/server";
import { getServerSecrets } from "@/lib/env";
import { getSupabaseAdminClient } from "@/lib/supabase/admin";

interface RazorpayWebhookEvent {
  event?: string;
  payload?: {
    subscription?: {
      entity?: {
        id?: string;
        current_end?: number;
        status?: string;
      };
    };
  };
}

function isValidSignature(body: string, signature: string, secret: string): boolean {
  const expected = createHmac("sha256", secret).update(body).digest();
  let actual: Buffer;
  try {
    actual = Buffer.from(signature, "hex");
  } catch {
    return false;
  }
  return actual.length === expected.length && timingSafeEqual(actual, expected);
}

export async function POST(req: Request) {
  const secrets = getServerSecrets();
  const signature = req.headers.get("x-razorpay-signature");
  if (!secrets.razorpayWebhookSecret || !signature) {
    return NextResponse.json({ error: "Webhook is not configured." }, { status: 503 });
  }

  const contentLength = Number(req.headers.get("content-length") ?? 0);
  if (contentLength > 1_000_000) {
    return NextResponse.json({ error: "Webhook payload is too large." }, { status: 413 });
  }
  const reader = req.body?.getReader();
  if (!reader) return NextResponse.json({ error: "Webhook payload is empty." }, { status: 400 });
  const chunks: Uint8Array[] = [];
  let totalBytes = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    totalBytes += value.byteLength;
    if (totalBytes > 1_000_000) {
      await reader.cancel();
      return NextResponse.json({ error: "Webhook payload is too large." }, { status: 413 });
    }
    chunks.push(value);
  }
  const bytes = new Uint8Array(totalBytes);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  const rawBody = new TextDecoder().decode(bytes);
  if (!isValidSignature(rawBody, signature, secrets.razorpayWebhookSecret)) {
    return NextResponse.json({ error: "Invalid webhook signature." }, { status: 401 });
  }

  let event: RazorpayWebhookEvent;
  try {
    event = JSON.parse(rawBody) as RazorpayWebhookEvent;
  } catch {
    return NextResponse.json({ error: "Invalid webhook payload." }, { status: 400 });
  }

  const subscription = event.payload?.subscription?.entity;
  if (!subscription?.id) {
    return NextResponse.json({ received: true });
  }

  const statusByEvent: Record<string, string> = {
    "subscription.activated": "active",
    "subscription.charged": "active",
    "subscription.halted": "past_due",
    "subscription.cancelled": "cancelled",
    "subscription.completed": "cancelled",
    "subscription.pending": "inactive",
    "subscription.authenticated": "inactive",
    "subscription.paused": "inactive"
  };
  const subscriptionStatus = statusByEvent[event.event ?? ""];
  if (!subscriptionStatus) return NextResponse.json({ received: true });

  const admin = getSupabaseAdminClient();
  const { data: localSubscription, error: lookupError } = await admin
    .from("razorpay_subscriptions")
    .select("subject_type, subject_id, plan_code, status")
    .eq("razorpay_subscription_id", subscription.id)
    .maybeSingle();
  if (lookupError) {
    console.error("[FixSpin] Razorpay webhook subscription lookup failed");
    return NextResponse.json({ error: "Unable to process webhook." }, { status: 500 });
  }
  if (!localSubscription) {
    return NextResponse.json({ error: "Subscription not found." }, { status: 404 });
  }
  if (
    localSubscription.status === "cancelled" ||
    localSubscription.status === "completed" ||
    (subscriptionStatus === "inactive" &&
      ["active", "halted", "cancelled", "completed"].includes(localSubscription.status))
  ) {
    return NextResponse.json({ received: true });
  }

  const [{ error: providerUpdateError }, { error: subscriptionUpdateError }] = await Promise.all([
    admin
      .from("razorpay_subscriptions")
      .update({ status: subscription.status ?? subscriptionStatus })
      .eq("razorpay_subscription_id", subscription.id),
    admin.from("subscriptions").upsert(
      {
        subject_type: localSubscription.subject_type,
        subject_id: localSubscription.subject_id,
        plan_code: localSubscription.plan_code,
        status: subscriptionStatus,
        current_period_end: subscription.current_end
          ? new Date(subscription.current_end * 1000).toISOString()
          : null
      },
      { onConflict: "subject_type,subject_id" }
    )
  ]);
  if (providerUpdateError || subscriptionUpdateError) {
    console.error("[FixSpin] Razorpay webhook subscription update failed");
    return NextResponse.json({ error: "Unable to process webhook." }, { status: 500 });
  }

  return NextResponse.json({ received: true });
}
