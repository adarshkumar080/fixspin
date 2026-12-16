import {
  AppError,
  CompleteRepairInputSchema,
  CreateAmendmentInputSchema,
  CreateDisputeInputSchema,
  CreateRepairJobInputSchema,
  CustomerApprovalInputSchema,
  DiagnoseRepairInputSchema,
  ERROR_CODES,
  ResolveDisputeInputSchema,
  SendEstimateInputSchema,
  type UserRole
} from "@fixspin/shared";
import type { SupabaseClient } from "@supabase/supabase-js";
import { createSupabaseIdempotencyStore, withIdempotency } from "@/lib/services/idempotency";

export async function createRepairJobViaSupabase(args: {
  admin: SupabaseClient;
  actorId: string;
  rawInput: unknown;
  idempotencyKey: string | null;
  requestId: string;
}) {
  const parsed = CreateRepairJobInputSchema.safeParse(args.rawInput);
  if (!parsed.success) {
    throw new AppError(
      ERROR_CODES.VALIDATION_ERROR,
      parsed.error.issues[0]?.message ?? "Invalid repair job request.",
      400
    );
  }
  const input = parsed.data;
  const store = createSupabaseIdempotencyStore(args.admin);

  return withIdempotency({
    store,
    actorId: args.actorId,
    endpoint: "POST:/api/repairs",
    idempotencyKey: args.idempotencyKey,
    payload: input,
    execute: async () => {
      const { data, error } = await args.admin.rpc("create_repair_job_tx", {
        p_actor_id: args.actorId,
        p_device_id: input.deviceId,
        p_grant_id: input.grantId,
        p_intake_notes: input.intakeNotes,
        p_technician_id: input.technicianId ?? null,
        p_request_id: args.requestId
      });

      if (error || !data) {
        if (error?.code === "42501") {
          throw new AppError(ERROR_CODES.FORBIDDEN, error.message, 403);
        }
        throw new AppError(
          ERROR_CODES.NOT_FOUND_OR_DENIED,
          "Not found or access not granted.",
          404
        );
      }

      return {
        statusCode: 201,
        body: { jobId: String(data) }
      };
    }
  });
}

export async function transitionRepairJobViaSupabase(args: {
  admin: SupabaseClient;
  actorId: string;
  jobId: string;
  action: string;
  rawPayload: unknown;
  requestId: string;
}) {
  let payload: Record<string, unknown> = {};

  switch (args.action) {
    case "diagnose": {
      const p = DiagnoseRepairInputSchema.safeParse(args.rawPayload);
      if (!p.success) {
        throw new AppError(
          ERROR_CODES.VALIDATION_ERROR,
          p.error.issues[0]?.message ?? "Diagnosis notes are required.",
          400
        );
      }
      payload = p.data;
      break;
    }
    case "send_estimate": {
      const p = SendEstimateInputSchema.safeParse(args.rawPayload);
      if (!p.success) {
        throw new AppError(
          ERROR_CODES.VALIDATION_ERROR,
          p.error.issues[0]?.message ?? "Invalid estimate.",
          400
        );
      }
      payload = p.data;
      break;
    }
    case "approve_estimate":
    case "reject_estimate": {
      const decision = args.action === "approve_estimate" ? "approved" : "rejected";
      const p = CustomerApprovalInputSchema.safeParse({
        ...(typeof args.rawPayload === "object" && args.rawPayload ? args.rawPayload : {}),
        decision
      });
      if (!p.success) {
        throw new AppError(
          ERROR_CODES.VALIDATION_ERROR,
          p.error.issues[0]?.message ?? "Invalid estimate decision.",
          400
        );
      }
      payload = p.data;
      break;
    }
    case "complete": {
      const p = CompleteRepairInputSchema.safeParse(args.rawPayload);
      if (!p.success) {
        throw new AppError(
          ERROR_CODES.VALIDATION_ERROR,
          p.error.issues[0]?.message ?? "Completion summary and work performed are required.",
          400
        );
      }
      payload = p.data;
      break;
    }
    case "dispute": {
      const raw = (args.rawPayload ?? {}) as { reason?: string };
      if (!raw.reason || raw.reason.trim().length < 10) {
        throw new AppError(
          ERROR_CODES.VALIDATION_ERROR,
          "Please provide a dispute reason of at least 10 characters.",
          400
        );
      }
      payload = { reason: raw.reason.trim() };
      break;
    }
    case "start_work":
    case "confirm":
    case "cancel":
    case "request_correction":
      payload = {};
      break;
    default:
      throw new AppError(ERROR_CODES.VALIDATION_ERROR, "Unsupported repair action.", 400);
  }

  const { data, error } = await args.admin.rpc("transition_repair_job_tx", {
    p_actor_id: args.actorId,
    p_job_id: args.jobId,
    p_action: args.action,
    p_payload: payload,
    p_request_id: args.requestId
  });

  if (error) {
    if (error.code === "22023" || error.message.includes("ILLEGAL_TRANSITION")) {
      throw new AppError(ERROR_CODES.ILLEGAL_TRANSITION, error.message, 409);
    }
    if (error.code === "42501" || error.message.includes("FORBIDDEN")) {
      throw new AppError(ERROR_CODES.FORBIDDEN, error.message, 403);
    }
    if (error.code === "P0002") {
      throw new AppError(ERROR_CODES.NOT_FOUND_OR_DENIED, "Not found or access not granted.", 404);
    }
    throw new AppError(ERROR_CODES.INTERNAL_ERROR, "Failed to update repair job.", 500);
  }

  return data as Record<string, unknown>;
}

export async function submitAmendmentViaSupabase(args: {
  admin: SupabaseClient;
  actorId: string;
  rawInput: unknown;
  requestId: string;
}): Promise<{ amendmentId: string }> {
  const parsed = CreateAmendmentInputSchema.safeParse(args.rawInput);
  if (!parsed.success) {
    throw new AppError(
      ERROR_CODES.VALIDATION_ERROR,
      parsed.error.issues[0]?.message ?? "Invalid amendment payload.",
      400
    );
  }
  const input = parsed.data;

  const { data, error } = await args.admin.rpc("submit_repair_amendment_tx", {
    p_actor_id: args.actorId,
    p_repair_record_id: input.repairRecordId,
    p_reason: input.reason,
    p_field_diff: input.fieldDiff,
    p_request_id: args.requestId
  });

  if (error || !data) {
    if (error?.code === "42501") {
      throw new AppError(ERROR_CODES.FORBIDDEN, error.message, 403);
    }
    throw new AppError(ERROR_CODES.NOT_FOUND_OR_DENIED, "Not found or access not granted.", 404);
  }

  return { amendmentId: String(data) };
}

export async function openDisputeViaSupabase(args: {
  supabase: SupabaseClient;
  admin: SupabaseClient;
  actorId: string;
  actorRole: UserRole;
  rawInput: unknown;
  requestId: string;
}): Promise<{ disputeId: string }> {
  const parsed = CreateDisputeInputSchema.safeParse(args.rawInput);
  if (!parsed.success) {
    throw new AppError(
      ERROR_CODES.VALIDATION_ERROR,
      parsed.error.issues[0]?.message ?? "Invalid dispute request.",
      400
    );
  }
  const input = parsed.data;

  if (input.repairJobId) {
    const res = await transitionRepairJobViaSupabase({
      admin: args.admin,
      actorId: args.actorId,
      jobId: input.repairJobId,
      action: "dispute",
      rawPayload: { reason: input.reason },
      requestId: args.requestId
    });
    return { disputeId: String(res.disputeId) };
  }

  const { data, error } = await args.supabase
    .from("disputes")
    .insert({
      device_id: input.deviceId,
      opened_by: args.actorId,
      reason: input.reason
    })
    .select("id")
    .single();

  if (error || !data) {
    throw new AppError(ERROR_CODES.FORBIDDEN, "Unable to open dispute for this device.", 403);
  }

  await args.admin.rpc("write_audit_log", {
    p_actor_id: args.actorId,
    p_actor_role: args.actorRole,
    p_action: "dispute.opened",
    p_target_type: "dispute",
    p_target_id: data.id as string,
    p_request_id: args.requestId,
    p_metadata: { device_id: input.deviceId }
  });

  return { disputeId: data.id as string };
}

export async function resolveDisputeViaSupabase(args: {
  supabase: SupabaseClient;
  admin: SupabaseClient;
  actorId: string;
  actorRole: UserRole;
  disputeId: string;
  rawInput: unknown;
  requestId: string;
}) {
  if (args.actorRole !== "platform_admin") {
    throw new AppError(
      ERROR_CODES.FORBIDDEN,
      "Only platform administrators can resolve disputes.",
      403
    );
  }

  const parsed = ResolveDisputeInputSchema.safeParse(args.rawInput);
  if (!parsed.success) {
    throw new AppError(
      ERROR_CODES.VALIDATION_ERROR,
      parsed.error.issues[0]?.message ?? "Invalid dispute resolution.",
      400
    );
  }
  const input = parsed.data;

  const { data, error } = await args.supabase
    .from("disputes")
    .update({
      status: input.status,
      resolution_notes: input.resolutionNotes,
      resolved_by: args.actorId,
      resolved_at: new Date().toISOString()
    })
    .eq("id", args.disputeId)
    .select("id, status, resolved_at")
    .maybeSingle();

  if (error || !data) {
    throw new AppError(ERROR_CODES.NOT_FOUND_OR_DENIED, "Dispute not found.", 404);
  }

  await args.admin.rpc("write_audit_log", {
    p_actor_id: args.actorId,
    p_actor_role: args.actorRole,
    p_action: `dispute.${input.status}`,
    p_target_type: "dispute",
    p_target_id: data.id as string,
    p_request_id: args.requestId,
    p_metadata: { status: input.status }
  });

  return data;
}
