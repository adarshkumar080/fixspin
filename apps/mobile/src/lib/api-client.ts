import {
  RegisterDeviceInputSchema,
  CreateRepairJobInputSchema,
  CustomerApprovalInputSchema,
  type RegisterDeviceInput
} from "@fixspin/shared";

export async function apiRequest<T>(args: {
  baseUrl: string;
  path: string;
  method?: "GET" | "POST" | "PATCH";
  accessToken?: string;
  body?: unknown;
  idempotencyKey?: string;
}): Promise<T> {
  const res = await fetch(`${args.baseUrl.replace(/\/$/, "")}${args.path}`, {
    method: args.method ?? "GET",
    headers: {
      "Content-Type": "application/json",
      ...(args.accessToken ? { Authorization: `Bearer ${args.accessToken}` } : {}),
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
