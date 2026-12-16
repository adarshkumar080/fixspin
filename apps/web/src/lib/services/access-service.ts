import {
  AppError,
  CreateAccessCodeInputSchema,
  ERROR_CODES,
  LookupDeviceInputSchema,
  validateFixSpinId,
  type UserRole
} from "@fixspin/shared";
import { generateAccessCode, hashAccessCode } from "@fixspin/shared/crypto";
import type { SupabaseClient } from "@supabase/supabase-js";
import { requireCryptoConfig } from "@/lib/env";

export async function issueAccessCode(args: {
  supabase: SupabaseClient;
  admin: SupabaseClient;
  actorId: string;
  actorRole: UserRole;
  rawInput: unknown;
  requestId: string;
}): Promise<{ id: string; code: string; expiresAt: string; scope: string[] }> {
  const parsed = CreateAccessCodeInputSchema.safeParse(args.rawInput);
  if (!parsed.success) {
    throw new AppError(
      ERROR_CODES.VALIDATION_ERROR,
      parsed.error.issues[0]?.message ?? "Invalid access code request.",
      400
    );
  }
  const input = parsed.data;
  const cryptoCfg = requireCryptoConfig();

  // Verify caller is current owner via RLS
  const { data: ownRow } = await args.supabase
    .from("device_ownerships")
    .select("id")
    .eq("device_id", input.deviceId)
    .eq("owner_id", args.actorId)
    .is("ended_at", null)
    .maybeSingle();

  if (!ownRow) {
    throw new AppError(ERROR_CODES.NOT_FOUND_OR_DENIED, "Not found or access not granted.", 404);
  }

  const code = generateAccessCode();
  const codeHash = hashAccessCode(code, cryptoCfg.hmacKeyHex);
  const expiresAt = new Date(Date.now() + input.expiresInMinutes * 60_000).toISOString();

  const { data: created, error } = await args.supabase
    .from("access_codes")
    .insert({
      device_id: input.deviceId,
      issued_by: args.actorId,
      code_hash: codeHash,
      intended_scope: input.scope,
      expires_at: expiresAt
    })
    .select("id, expires_at, intended_scope")
    .single();

  if (error || !created) {
    throw new AppError(ERROR_CODES.INTERNAL_ERROR, "Unable to issue access code.", 500);
  }

  await args.admin.rpc("write_audit_log", {
    p_actor_id: args.actorId,
    p_actor_role: args.actorRole,
    p_action: "access_code.issued",
    p_target_type: "device",
    p_target_id: input.deviceId,
    p_request_id: args.requestId,
    p_metadata: { scope: input.scope, expires_at: expiresAt }
  });

  return {
    id: created.id as string,
    code,
    expiresAt: created.expires_at as string,
    scope: created.intended_scope as string[]
  };
}

export interface LookupTxPort {
  redeemAccessCodeTx(params: {
    actorId: string;
    fixspinId: string;
    codeHash: string;
    granteeType: "user" | "business";
    granteeId: string;
    grantHours: number;
    requestId: string;
  }): Promise<string>;
}

/**
 * Resolves a FixSpin ID + owner access code into a scoped grant.
 * Always throws identical NOT_FOUND_OR_DENIED (404) for missing devices, bad codes,
 * expired/revoked codes, or unauthorized callers (§3).
 */
export async function lookupDeviceWithAccessCode(args: {
  txPort: LookupTxPort;
  actorId: string;
  rawInput: unknown;
  requestId: string;
}): Promise<{ grantId: string; fixspinId: string }> {
  const parsed = LookupDeviceInputSchema.safeParse(args.rawInput);
  if (!parsed.success) {
    throw new AppError(ERROR_CODES.NOT_FOUND_OR_DENIED, "Not found or access not granted.", 404);
  }

  const input = parsed.data;
  const idCheck = validateFixSpinId(input.fixspinId);
  if (!idCheck.valid || !idCheck.normalized) {
    throw new AppError(ERROR_CODES.NOT_FOUND_OR_DENIED, "Not found or access not granted.", 404);
  }

  if (input.grantTarget === "business" && !input.businessId) {
    throw new AppError(ERROR_CODES.NOT_FOUND_OR_DENIED, "Not found or access not granted.", 404);
  }

  const cryptoCfg = requireCryptoConfig();
  const codeHash = hashAccessCode(input.accessCode, cryptoCfg.hmacKeyHex);
  const granteeType = input.grantTarget === "business" ? "business" : "user";
  const granteeId = granteeType === "business" ? input.businessId! : args.actorId;

  try {
    const grantId = await args.txPort.redeemAccessCodeTx({
      actorId: args.actorId,
      fixspinId: idCheck.normalized,
      codeHash,
      granteeType,
      granteeId,
      grantHours: 24,
      requestId: args.requestId
    });
    return { grantId, fixspinId: idCheck.normalized };
  } catch {
    throw new AppError(ERROR_CODES.NOT_FOUND_OR_DENIED, "Not found or access not granted.", 404);
  }
}

export async function lookupDeviceViaSupabase(args: {
  admin: SupabaseClient;
  actorId: string;
  rawInput: unknown;
  requestId: string;
}) {
  return lookupDeviceWithAccessCode({
    actorId: args.actorId,
    rawInput: args.rawInput,
    requestId: args.requestId,
    txPort: {
      async redeemAccessCodeTx(params) {
        const { data, error } = await args.admin.rpc("redeem_access_code_tx", {
          p_actor_id: params.actorId,
          p_fixspin_id: params.fixspinId,
          p_code_hash: params.codeHash,
          p_grantee_type: params.granteeType,
          p_grantee_id: params.granteeId,
          p_grant_hours: params.grantHours,
          p_request_id: params.requestId
        });
        if (error || !data) {
          throw new Error("NOT_FOUND_OR_DENIED");
        }
        return String(data);
      }
    }
  });
}

export async function revokeAccessGrant(args: {
  supabase: SupabaseClient;
  admin: SupabaseClient;
  actorId: string;
  actorRole: UserRole;
  grantId: string;
  requestId: string;
}): Promise<{ grantId: string; revokedAt: string }> {
  const nowIso = new Date().toISOString();
  const { data, error } = await args.supabase
    .from("access_grants")
    .update({
      revoked_at: nowIso,
      revoked_by: args.actorId
    })
    .eq("id", args.grantId)
    .is("revoked_at", null)
    .select("id, device_id, revoked_at")
    .maybeSingle();

  if (error || !data) {
    throw new AppError(ERROR_CODES.NOT_FOUND_OR_DENIED, "Not found or access not granted.", 404);
  }

  await args.admin.rpc("write_audit_log", {
    p_actor_id: args.actorId,
    p_actor_role: args.actorRole,
    p_action: "grant.revoked",
    p_target_type: "access_grant",
    p_target_id: data.id as string,
    p_request_id: args.requestId,
    p_metadata: { device_id: data.device_id }
  });

  return {
    grantId: data.id as string,
    revokedAt: data.revoked_at as string
  };
}
