import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import {
  RegisterDeviceInputSchema,
  CreateRepairJobInputSchema,
  CustomerApprovalInputSchema,
  type RegisterDeviceInput
} from "@fixspin/shared";
import { getMobileConfig } from "./config";

let cachedSupabase: SupabaseClient | null = null;

export function getMobileSupabase(): SupabaseClient | null {
  const cfg = getMobileConfig();
  if (!cfg.configured || !cfg.supabaseUrl || !cfg.supabaseAnonKey) return null;
  if (!cachedSupabase) {
    cachedSupabase = createClient(cfg.supabaseUrl, cfg.supabaseAnonKey);
  }
  return cachedSupabase;
}

export async function apiRequest<T>(args: {
  baseUrl: string;
  path: string;
  method?: "GET" | "POST" | "PATCH";
  accessToken: string;
  body?: unknown;
  idempotencyKey?: string;
}): Promise<T> {
  const res = await fetch(`${args.baseUrl.replace(/\/$/, "")}${args.path}`, {
    method: args.method ?? "GET",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${args.accessToken}`,
      ...(args.idempotencyKey ? { "Idempotency-Key": args.idempotencyKey } : {})
    },
    ...(args.body !== undefined ? { body: JSON.stringify(args.body) } : {})
  });
  const json = (await res.json().catch(() => ({}))) as T & {
    error?: { message?: string };
  };
  if (!res.ok) {
    throw new Error(json.error?.message ?? `Request failed (${res.status})`);
  }
  return json;
}

export function validateDeviceRegistrationForMobile(input: RegisterDeviceInput) {
  return RegisterDeviceInputSchema.safeParse(input);
}

export function validateRepairCreationForMobile(input: unknown) {
  return CreateRepairJobInputSchema.safeParse(input);
}

export function validateEstimateDecisionForMobile(input: unknown) {
  return CustomerApprovalInputSchema.safeParse(input);
}
