import {
  AppError,
  CreateShareLinkInputSchema,
  ERROR_CODES,
  InitiateTransferInputSchema,
  TransferActionInputSchema,
  maskIdentifierLast4,
  type UserRole
} from "@fixspin/shared";
import {
  generateOpaqueToken,
  hashOpaqueToken,
  hashRecipientEmail
} from "@fixspin/shared/crypto";
import type { SupabaseClient } from "@supabase/supabase-js";
import { requireCryptoConfig } from "@/lib/env";

export async function initiateTransferViaSupabase(args: {
  admin: SupabaseClient;
  actorId: string;
  rawInput: unknown;
  requestId: string;
}): Promise<{ transferId: string; inviteToken: string }> {
  const parsed = InitiateTransferInputSchema.safeParse(args.rawInput);
  if (!parsed.success) {
    throw new AppError(
      ERROR_CODES.VALIDATION_ERROR,
      parsed.error.issues[0]?.message ?? "Invalid transfer request.",
      400
    );
  }
  const input = parsed.data;
  const cryptoCfg = requireCryptoConfig();
  const inviteToken = generateOpaqueToken();
  const tokenHash = hashOpaqueToken(inviteToken, cryptoCfg.hmacKeyHex);
  const toEmailHash = hashRecipientEmail(input.toEmail, cryptoCfg.hmacKeyHex);

  const { data, error } = await args.admin.rpc("initiate_transfer_tx", {
    p_actor_id: args.actorId,
    p_device_id: input.deviceId,
    p_to_email_hash: toEmailHash,
    p_token_hash: tokenHash,
    p_expiry_days: input.expiryDays,
    p_request_id: args.requestId
  });

  if (error || !data) {
    if (error?.code === "42501") {
      throw new AppError(ERROR_CODES.FORBIDDEN, error.message, 403);
    }
    if (error?.code === "23505") {
      throw new AppError(
        ERROR_CODES.CONFLICT,
        "A pending ownership transfer already exists for this device.",
        409
      );
    }
    throw new AppError(ERROR_CODES.INTERNAL_ERROR, "Unable to initiate transfer.", 500);
  }

  return { transferId: String(data), inviteToken };
}

export async function handleTransferActionViaSupabase(args: {
  admin: SupabaseClient;
  actorId: string;
  actorEmail: string;
  transferId: string;
  rawInput: unknown;
  requestId: string;
}) {
  const parsed = TransferActionInputSchema.safeParse(args.rawInput);
  if (!parsed.success) {
    throw new AppError(
      ERROR_CODES.VALIDATION_ERROR,
      parsed.error.issues[0]?.message ?? "Invalid transfer action.",
      400
    );
  }
  const input = parsed.data;
  const cryptoCfg = requireCryptoConfig();

  if (input.action === "accept") {
    if (!input.token) {
      throw new AppError(ERROR_CODES.VALIDATION_ERROR, "Transfer token is required.", 400);
    }
    const tokenHash = hashOpaqueToken(input.token, cryptoCfg.hmacKeyHex);
    const actorEmailHash = hashRecipientEmail(args.actorEmail, cryptoCfg.hmacKeyHex);

    const { data, error } = await args.admin.rpc("accept_transfer_tx", {
      p_actor_id: args.actorId,
      p_token_hash: tokenHash,
      p_actor_email_hash: actorEmailHash,
      p_request_id: args.requestId
    });

    if (error || !data) {
      if (error?.code === "42501") {
        throw new AppError(ERROR_CODES.FORBIDDEN, error.message, 403);
      }
      if (error?.code === "22023") {
        throw new AppError(ERROR_CODES.CONFLICT, error.message, 409);
      }
      throw new AppError(ERROR_CODES.NOT_FOUND_OR_DENIED, "Transfer not found.", 404);
    }
    return data as Record<string, unknown>;
  }

  const { data, error } = await args.admin.rpc("cancel_or_dispute_transfer_tx", {
    p_actor_id: args.actorId,
    p_transfer_id: args.transferId,
    p_action: input.action,
    p_reason: input.reason ?? null,
    p_request_id: args.requestId
  });

  if (error || !data) {
    if (error?.code === "42501") {
      throw new AppError(ERROR_CODES.FORBIDDEN, error.message, 403);
    }
    if (error?.code === "22023") {
      throw new AppError(ERROR_CODES.CONFLICT, error.message, 409);
    }
    throw new AppError(ERROR_CODES.NOT_FOUND_OR_DENIED, "Transfer not found.", 404);
  }
  return data as Record<string, unknown>;
}

export async function createShareLinkViaSupabase(args: {
  supabase: SupabaseClient;
  admin: SupabaseClient;
  actorId: string;
  actorRole: UserRole;
  rawInput: unknown;
  requestId: string;
}): Promise<{ id: string; shareToken: string; expiresAt: string; scope: string[] }> {
  const parsed = CreateShareLinkInputSchema.safeParse(args.rawInput);
  if (!parsed.success) {
    throw new AppError(
      ERROR_CODES.VALIDATION_ERROR,
      parsed.error.issues[0]?.message ?? "Invalid share link request.",
      400
    );
  }
  const input = parsed.data;
  const cryptoCfg = requireCryptoConfig();
  const shareToken = generateOpaqueToken();
  const tokenHash = hashOpaqueToken(shareToken, cryptoCfg.hmacKeyHex);
  const expiresAt = new Date(Date.now() + input.expiresInHours * 3600_000).toISOString();

  const { data, error } = await args.supabase
    .from("share_links")
    .insert({
      device_id: input.deviceId,
      created_by: args.actorId,
      token_hash: tokenHash,
      scope: input.scope,
      expires_at: expiresAt
    })
    .select("id, expires_at, scope")
    .single();

  if (error || !data) {
    throw new AppError(ERROR_CODES.FORBIDDEN, "Only the current device owner can create share links.", 403);
  }

  await args.admin.rpc("write_audit_log", {
    p_actor_id: args.actorId,
    p_actor_role: args.actorRole,
    p_action: "share_link.created",
    p_target_type: "share_link",
    p_target_id: data.id as string,
    p_request_id: args.requestId,
    p_metadata: { device_id: input.deviceId, scope: input.scope }
  });

  return {
    id: data.id as string,
    shareToken,
    expiresAt: data.expires_at as string,
    scope: data.scope as string[]
  };
}

export async function resolveShareLinkViaSupabase(args: {
  admin: SupabaseClient;
  rawToken: string;
}) {
  const cryptoCfg = requireCryptoConfig();
  const tokenHash = hashOpaqueToken(args.rawToken, cryptoCfg.hmacKeyHex);

  const { data, error } = await args.admin.rpc("resolve_share_link_tx", {
    p_token_hash: tokenHash
  });

  if (error || !data) {
    throw new AppError(
      ERROR_CODES.NOT_FOUND_OR_DENIED,
      "Share link is invalid, expired, or revoked.",
      404
    );
  }

  const raw = data as {
    fixspinId: string;
    category: string;
    brand: string;
    model: string;
    modelNumber: string | null;
    status: string;
    verificationState: string;
    scope: string[];
    expiresAt: string;
    identifiers: Array<{ identifierType: string; last4: string }>;
    repairs: Array<{
      summary: string;
      workPerformed: string;
      totalAmountPaise: number;
      currency: string;
      finalizedAt: string;
    }>;
  };

  return {
    ...raw,
    identifiers: (raw.identifiers ?? []).map((i) => ({
      identifierType: i.identifierType,
      maskedValue: maskIdentifierLast4(i.last4)
    }))
  };
}
