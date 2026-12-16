import {
  AppError,
  ERROR_CODES,
  RegisterDeviceInputSchema,
  UpdateDeviceInputSchema,
  maskIdentifierLast4,
  validateFixSpinId,
  type RegisterDeviceInput,
  type UpdateDeviceInput,
  type UserRole
} from "@fixspin/shared";
import { encryptIdentifier, generateFixSpinId } from "@fixspin/shared/crypto";
import type { SupabaseClient } from "@supabase/supabase-js";
import { getPublicConfig, requireCryptoConfig } from "@/lib/env";
import { createSupabaseIdempotencyStore, withIdempotency } from "@/lib/services/idempotency";

export interface MaskedIdentifierSummary {
  id: string;
  identifierType: string;
  maskedValue: string;
  keyVersion: string;
  createdAt: string;
}

export interface DevicePassportView {
  id: string;
  fixspinId: string;
  regionCode: string;
  category: string;
  brand: string;
  model: string;
  modelNumber: string | null;
  specs: Record<string, unknown>;
  status: string;
  verificationState: string;
  createdAt: string;
  updatedAt: string;
  accessMode: "owner" | "grant" | "platform_admin";
  grantScopes: string[];
  identifiers: MaskedIdentifierSummary[];
  ownershipStartedAt: string | null;
}

export interface DeviceListItem {
  id: string;
  fixspinId: string;
  category: string;
  brand: string;
  model: string;
  status: string;
  verificationState: string;
  createdAt: string;
}

export interface DeviceTxPort {
  registerDeviceTx(params: {
    actorId: string;
    fixspinId: string;
    regionCode: string;
    category: string;
    brand: string;
    model: string;
    modelNumber: string | null;
    specs: Record<string, unknown>;
    encryptedIdentifiers: Array<{
      identifierType: string;
      ciphertext: string;
      iv: string;
      authTag: string;
      keyVersion: string;
      hmacSha256: string;
      last4: string;
    }>;
    requestId: string;
  }): Promise<string>;
}

/**
 * Generates a CSPRNG FixSpin ID and retries on unique-key collision (§5.1).
 */
export async function registerDeviceWithRetry(args: {
  txPort: DeviceTxPort;
  actorId: string;
  actorRole: UserRole;
  rawInput: unknown;
  requestId: string;
  regionCode?: string;
  idGenerator?: (region: string) => string;
  maxAttempts?: number;
}): Promise<{ deviceId: string; fixspinId: string }> {
  if (args.actorRole !== "customer") {
    throw new AppError(
      ERROR_CODES.FORBIDDEN,
      "Only customer accounts may register new devices.",
      403
    );
  }

  const parsed = RegisterDeviceInputSchema.safeParse(args.rawInput);
  if (!parsed.success) {
    throw new AppError(
      ERROR_CODES.VALIDATION_ERROR,
      parsed.error.issues[0]?.message ?? "Invalid device details.",
      400
    );
  }

  const input: RegisterDeviceInput = parsed.data;
  const cryptoCfg = requireCryptoConfig();
  const region = (args.regionCode ?? getPublicConfig().region).toUpperCase();
  const genId = args.idGenerator ?? generateFixSpinId;
  const maxAttempts = args.maxAttempts ?? 5;

  const encryptedIdentifiers = (input.identifiers ?? []).map((item) => {
    const enc = encryptIdentifier(item.value, {
      encryptionKeyHex: cryptoCfg.encryptionKeyHex,
      keyVersion: cryptoCfg.encryptionKeyVersion,
      hmacKeyHex: cryptoCfg.hmacKeyHex
    });
    return {
      identifierType: item.identifierType,
      ciphertext: enc.ciphertext,
      iv: enc.iv,
      authTag: enc.authTag,
      keyVersion: enc.keyVersion,
      hmacSha256: enc.hmacSha256,
      last4: enc.last4
    };
  });

  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    const fixspinId = genId(region);
    try {
      const deviceId = await args.txPort.registerDeviceTx({
        actorId: args.actorId,
        fixspinId,
        regionCode: region,
        category: input.category,
        brand: input.brand,
        model: input.model,
        modelNumber: input.modelNumber ?? null,
        specs: input.specs ?? {},
        encryptedIdentifiers,
        requestId: args.requestId
      });
      return { deviceId, fixspinId };
    } catch (err) {
      const code =
        typeof err === "object" && err !== null && "code" in err
          ? String((err as { code: unknown }).code)
          : "";
      const message = err instanceof Error ? err.message : "";
      const isUniqueCollision = code === "23505" || message.includes("23505") || message.includes("fixspin_id");
      if (isUniqueCollision && attempt < maxAttempts) {
        continue;
      }
      if (isUniqueCollision) {
        throw new AppError(
          ERROR_CODES.ID_COLLISION,
          "Could not allocate a unique FixSpin ID. Please retry.",
          409
        );
      }
      throw err;
    }
  }

  throw new AppError(ERROR_CODES.ID_COLLISION, "Could not allocate FixSpin ID.", 409);
}

export async function registerDeviceViaSupabase(args: {
  admin: SupabaseClient;
  actorId: string;
  actorRole: UserRole;
  rawInput: unknown;
  idempotencyKey: string | null;
  requestId: string;
}) {
  const store = createSupabaseIdempotencyStore(args.admin);
  return withIdempotency({
    store,
    actorId: args.actorId,
    endpoint: "POST:/api/devices",
    idempotencyKey: args.idempotencyKey,
    payload: args.rawInput,
    execute: async () => {
      const txPort: DeviceTxPort = {
        async registerDeviceTx(params) {
          const { data, error } = await args.admin.rpc("register_device_tx", {
            p_actor_id: params.actorId,
            p_fixspin_id: params.fixspinId,
            p_region_code: params.regionCode,
            p_category: params.category,
            p_brand: params.brand,
            p_model: params.model,
            p_model_number: params.modelNumber,
            p_specs: params.specs,
            p_identifiers: params.encryptedIdentifiers,
            p_request_id: params.requestId
          });
          if (error) {
            throw Object.assign(new Error(error.message), { code: error.code });
          }
          return String(data);
        }
      };
      const result = await registerDeviceWithRetry({
        txPort,
        actorId: args.actorId,
        actorRole: args.actorRole,
        rawInput: args.rawInput,
        requestId: args.requestId
      });
      return {
        statusCode: 201,
        body: {
          deviceId: result.deviceId,
          fixspinId: result.fixspinId
        }
      };
    }
  });
}

export async function listMyDevices(args: {
  supabase: SupabaseClient;
  actorId: string;
  cursor?: string | null;
  limit?: number;
}): Promise<{ items: DeviceListItem[]; nextCursor: string | null }> {
  const pageSize = Math.min(Math.max(args.limit ?? 20, 1), 50);

  let query = args.supabase
    .from("devices")
    .select(
      "id, fixspin_id, category, brand, model, status, verification_state, created_at, device_ownerships!inner(owner_id, ended_at)"
    )
    .eq("device_ownerships.owner_id", args.actorId)
    .is("device_ownerships.ended_at", null)
    .order("created_at", { ascending: false })
    .order("id", { ascending: false })
    .limit(pageSize + 1);

  if (args.cursor) {
    query = query.lt("created_at", args.cursor);
  }

  const { data, error } = await query;
  if (error) {
    throw new AppError(ERROR_CODES.INTERNAL_ERROR, "Unable to load devices.", 500);
  }

  const rows = data ?? [];
  const hasMore = rows.length > pageSize;
  const slice = hasMore ? rows.slice(0, pageSize) : rows;
  const nextCursor = hasMore ? ((slice[slice.length - 1]?.created_at as string) ?? null) : null;

  return {
    items: slice.map((r) => ({
      id: r.id as string,
      fixspinId: r.fixspin_id as string,
      category: r.category as string,
      brand: r.brand as string,
      model: r.model as string,
      status: r.status as string,
      verificationState: r.verification_state as string,
      createdAt: r.created_at as string
    })),
    nextCursor
  };
}

export async function getDevicePassportByFixSpinId(args: {
  supabase: SupabaseClient;
  admin: SupabaseClient | null;
  actorId: string;
  actorRole: UserRole;
  rawFixSpinId: string;
  requestId: string;
  adminReason?: string;
}): Promise<DevicePassportView> {
  const check = validateFixSpinId(args.rawFixSpinId);
  if (!check.valid || !check.normalized) {
    // Generic response: never leak existence or format validity on lookup (§3)
    throw new AppError(ERROR_CODES.NOT_FOUND_OR_DENIED, "Not found or access not granted.", 404);
  }

  // Query via user-scoped Supabase client so RLS enforces ownership/grant rules directly
  const { data: device, error } = await args.supabase
    .from("devices")
    .select(
      "id, fixspin_id, region_code, category, brand, model, model_number, specs, status, verification_state, created_at, updated_at"
    )
    .eq("fixspin_id", check.normalized)
    .maybeSingle();

  if (error || !device) {
    throw new AppError(ERROR_CODES.NOT_FOUND_OR_DENIED, "Not found or access not granted.", 404);
  }

  const { data: ownRow } = await args.supabase
    .from("device_ownerships")
    .select("started_at")
    .eq("device_id", device.id)
    .eq("owner_id", args.actorId)
    .is("ended_at", null)
    .maybeSingle();

  const isOwner = Boolean(ownRow);
  let grantScopes: string[] = [];
  if (isOwner) {
    grantScopes = ["view_passport", "view_repairs", "create_repair"];
  } else if (args.actorRole !== "platform_admin") {
    const nowIso = new Date().toISOString();
    const { data: grantRows } = await args.supabase
      .from("access_grants")
      .select("scope, expires_at, revoked_at")
      .eq("device_id", device.id)
      .is("revoked_at", null)
      .gt("expires_at", nowIso);

    const scopeSet = new Set<string>();
    for (const g of grantRows ?? []) {
      for (const s of (g.scope as string[]) ?? []) {
        scopeSet.add(s);
      }
    }
    grantScopes = [...scopeSet];
  }

  const accessMode: DevicePassportView["accessMode"] = isOwner
    ? "owner"
    : args.actorRole === "platform_admin"
      ? "platform_admin"
      : "grant";

  if (accessMode === "platform_admin" && args.admin) {
    if (!args.adminReason || args.adminReason.trim().length < 5) {
      throw new AppError(
        ERROR_CODES.FORBIDDEN,
        "Platform administrator inspection requires an audit reason.",
        403
      );
    }
    await args.admin.rpc("write_audit_log", {
      p_actor_id: args.actorId,
      p_actor_role: args.actorRole,
      p_action: "admin.device_passport_viewed",
      p_target_type: "device",
      p_target_id: device.id,
      p_request_id: args.requestId,
      p_metadata: { reason: args.adminReason.trim().slice(0, 300) }
    });
  }

  const { data: idRows } = await args.supabase
    .from("device_identifiers")
    .select("id, identifier_type, last4, key_version, created_at")
    .eq("device_id", device.id)
    .order("created_at", { ascending: true });

  return {
    id: device.id as string,
    fixspinId: device.fixspin_id as string,
    regionCode: device.region_code as string,
    category: device.category as string,
    brand: device.brand as string,
    model: device.model as string,
    modelNumber: (device.model_number as string | null) ?? null,
    specs: (device.specs as Record<string, unknown>) ?? {},
    status: device.status as string,
    verificationState: device.verification_state as string,
    createdAt: device.created_at as string,
    updatedAt: device.updated_at as string,
    accessMode,
    grantScopes,
    identifiers: (idRows ?? []).map((row) => ({
      id: row.id as string,
      identifierType: row.identifier_type as string,
      maskedValue: maskIdentifierLast4(row.last4 as string),
      keyVersion: row.key_version as string,
      createdAt: row.created_at as string
    })),
    ownershipStartedAt: (ownRow?.started_at as string | undefined) ?? null
  };
}

export async function updateOwnedDevice(args: {
  supabase: SupabaseClient;
  rawFixSpinId: string;
  rawInput: unknown;
}): Promise<{ fixspinId: string }> {
  const check = validateFixSpinId(args.rawFixSpinId);
  if (!check.valid || !check.normalized) {
    throw new AppError(ERROR_CODES.NOT_FOUND_OR_DENIED, "Not found or access not granted.", 404);
  }
  const parsed = UpdateDeviceInputSchema.safeParse(args.rawInput);
  if (!parsed.success) {
    throw new AppError(
      ERROR_CODES.VALIDATION_ERROR,
      parsed.error.issues[0]?.message ?? "Invalid update payload.",
      400
    );
  }
  const input: UpdateDeviceInput = parsed.data;
  const patch: Record<string, unknown> = {};
  if (input.brand !== undefined) patch.brand = input.brand;
  if (input.model !== undefined) patch.model = input.model;
  if (input.modelNumber !== undefined) patch.model_number = input.modelNumber;
  if (input.specs !== undefined) patch.specs = input.specs;

  const { data, error } = await args.supabase
    .from("devices")
    .update(patch)
    .eq("fixspin_id", check.normalized)
    .select("fixspin_id")
    .maybeSingle();

  if (error || !data) {
    throw new AppError(ERROR_CODES.NOT_FOUND_OR_DENIED, "Not found or access not granted.", 404);
  }
  return { fixspinId: data.fixspin_id as string };
}
