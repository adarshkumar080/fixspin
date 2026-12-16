import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { NextResponse } from "next/server";
import { z } from "zod";
import { AppError, ERROR_CODES } from "@fixspin/shared";
import { getPublicConfig } from "@/lib/env";
import { sendBackupEmailVerification } from "@/lib/email";
import { enforceRateLimit } from "@/lib/rate-limit";
import {
  getClientIp,
  getRequestId,
  requireAuthenticatedActor,
  toErrorResponse
} from "@/lib/request-context";
import { getSupabaseAdminClient } from "@/lib/supabase/admin";

const StartVerificationSchema = z.object({
  action: z.literal("start"),
  email: z.string().trim().email().max(254)
});

const VerifySchema = z.object({
  action: z.literal("verify"),
  token: z.string().regex(/^[a-f0-9]{64}$/)
});

const RequestSchema = z.discriminatedUnion("action", [StartVerificationSchema, VerifySchema]);

export async function POST(req: Request) {
  const requestId = getRequestId(req);
  try {
    const parsed = RequestSchema.safeParse(await req.json().catch(() => null));
    if (!parsed.success) {
      throw new AppError(ERROR_CODES.VALIDATION_ERROR, "Enter a valid email or verification link.", 400);
    }

    if (parsed.data.action === "verify") {
      await enforceRateLimit({
        key: `secondary-email-verify:${getClientIp(req)}`,
        limit: 30,
        windowSeconds: 900
      });
      const admin = getSupabaseAdminClient();
      const tokenHash = createHash("sha256").update(parsed.data.token).digest("hex");
      const { data: contact, error: lookupError } = await admin
        .from("profile_contact_emails")
        .select("user_id, verification_token_hash")
        .eq("verification_token_hash", tokenHash)
        .gt("verification_expires_at", new Date().toISOString())
        .is("verified_at", null)
        .maybeSingle();
      if (lookupError) {
        throw new AppError(ERROR_CODES.INTERNAL_ERROR, "Unable to verify that email.", 500);
      }

      const storedHash = contact?.verification_token_hash;
      const expected = Buffer.from(tokenHash, "hex");
      const actual = Buffer.from(storedHash ?? "", "hex");
      if (!contact || actual.length !== expected.length || !timingSafeEqual(actual, expected)) {
        throw new AppError(ERROR_CODES.NOT_FOUND_OR_DENIED, "Verification link is invalid or expired.", 400);
      }

      const { data: updatedContact, error: updateError } = await admin
        .from("profile_contact_emails")
        .update({
          verified_at: new Date().toISOString(),
          verification_token_hash: null,
          verification_expires_at: null
        })
        .eq("user_id", contact.user_id)
        .is("verified_at", null)
        .select("user_id")
        .maybeSingle();
      if (updateError || !updatedContact) {
        throw new AppError(ERROR_CODES.INTERNAL_ERROR, "Unable to verify that email.", 500);
      }

      return NextResponse.json({ verified: true }, { headers: { "x-request-id": requestId } });
    }

    const { actor, supabase } = await requireAuthenticatedActor();
    await enforceRateLimit({
      key: `secondary-email:${actor.id}:${getClientIp(req)}`,
      limit: 5,
      windowSeconds: 900
    });
    const admin = getSupabaseAdminClient();
    const email = parsed.data.email.toLowerCase();
    const { data: userData, error: userError } = await supabase.auth.getUser();
    if (userError || !userData.user?.email || email === userData.user.email.toLowerCase()) {
      throw new AppError(
        ERROR_CODES.VALIDATION_ERROR,
        "Use an email address different from your sign-in email.",
        400
      );
    }

    const { data: currentContact, error: currentContactError } = await admin
      .from("profile_contact_emails")
      .select("verified_at")
      .eq("user_id", actor.id)
      .maybeSingle();
    if (currentContactError) {
      throw new AppError(ERROR_CODES.INTERNAL_ERROR, "Unable to check backup email status.", 500);
    }
    if (currentContact?.verified_at) {
      throw new AppError(
        ERROR_CODES.CONFLICT,
        "Remove your existing backup email before adding another one.",
        409
      );
    }

    const token = randomBytes(32).toString("hex");
    const tokenHash = createHash("sha256").update(token).digest("hex");
    const expiresAt = new Date(Date.now() + 15 * 60 * 1000).toISOString();
    const { error: saveError } = await admin.from("profile_contact_emails").upsert(
      {
        user_id: actor.id,
        email,
        email_normalized: email,
        verification_token_hash: tokenHash,
        verification_expires_at: expiresAt,
        verified_at: null
      },
      { onConflict: "user_id" }
    );
    if (saveError) {
      throw new AppError(
        ERROR_CODES.CONFLICT,
        "That email cannot be used as a backup contact.",
        409
      );
    }

    const verificationUrl = new URL("/settings/account", getPublicConfig().appUrl);
    verificationUrl.searchParams.set("verify", token);
    await sendBackupEmailVerification(email, verificationUrl.toString());

    return NextResponse.json(
      { sent: true },
      { headers: { "x-request-id": requestId } }
    );
  } catch (err) {
    return toErrorResponse(err, requestId);
  }
}

export async function DELETE(req: Request) {
  const requestId = getRequestId(req);
  try {
    const { actor } = await requireAuthenticatedActor();
    await enforceRateLimit({
      key: `secondary-email:${actor.id}:${getClientIp(req)}`,
      limit: 5,
      windowSeconds: 900
    });

    const { error } = await getSupabaseAdminClient()
      .from("profile_contact_emails")
      .delete()
      .eq("user_id", actor.id);
    if (error) {
      throw new AppError(ERROR_CODES.INTERNAL_ERROR, "Unable to remove backup email.", 500);
    }
    return NextResponse.json({ removed: true }, { headers: { "x-request-id": requestId } });
  } catch (err) {
    return toErrorResponse(err, requestId);
  }
}
