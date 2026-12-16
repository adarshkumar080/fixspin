import type { RepairStatus, UserRole } from "./schemas.js";

/**
 * Authoritative §5.2 Repair State Machine transitions.
 * Mirrored in Supabase SQL function `public.transition_repair_job`.
 */
export const REPAIR_TRANSITIONS: Record<RepairStatus, readonly RepairStatus[]> = {
  created: ["diagnosed", "cancelled", "disputed"],
  diagnosed: ["estimate_sent", "cancelled", "disputed"],
  estimate_sent: ["approved", "rejected", "cancelled", "disputed"],
  approved: ["in_progress", "cancelled", "disputed"],
  rejected: ["estimate_sent", "cancelled", "disputed"],
  in_progress: ["completed", "cancelled", "disputed"],
  completed: ["customer_confirmed", "disputed", "correction_requested"],
  customer_confirmed: ["disputed", "correction_requested"],
  disputed: ["correction_requested"],
  correction_requested: [],
  cancelled: []
};

export const FINALIZED_REPAIR_STATUSES: ReadonlySet<RepairStatus> = new Set([
  "completed",
  "customer_confirmed",
  "disputed",
  "correction_requested"
]);

export type RepairActorKind = "customer" | "technician" | "platform_admin";

export function isFinalizedRepairStatus(status: RepairStatus): boolean {
  return FINALIZED_REPAIR_STATUSES.has(status);
}

export function canTransitionRepairStatus(args: {
  from: RepairStatus;
  to: RepairStatus;
  actorKind: RepairActorKind;
}): { allowed: boolean; reason?: string } {
  const { from, to, actorKind } = args;
  const allowedTargets = REPAIR_TRANSITIONS[from];
  if (!allowedTargets.includes(to)) {
    return {
      allowed: false,
      reason: `Transition from '${from}' to '${to}' is not permitted.`
    };
  }

  // Role-specific guards matching §5.2 table
  if (to === "diagnosed" || to === "estimate_sent" || to === "in_progress" || to === "completed") {
    if (actorKind !== "technician") {
      return { allowed: false, reason: `Only the assigned technician may move a job to '${to}'.` };
    }
  }

  if (to === "approved" || to === "rejected" || to === "customer_confirmed") {
    if (actorKind !== "customer") {
      return { allowed: false, reason: `Only the device owner may move a job to '${to}'.` };
    }
  }

  if (to === "cancelled") {
    if (from === "created" && actorKind !== "technician" && actorKind !== "customer") {
      return { allowed: false, reason: "Only customer or technician may cancel a created job." };
    }
    if (from === "estimate_sent" && actorKind !== "customer" && actorKind !== "technician") {
      return { allowed: false, reason: "Only customer or technician may cancel." };
    }
    if (
      (from === "diagnosed" || from === "approved" || from === "in_progress" || from === "rejected") &&
      actorKind !== "technician" &&
      actorKind !== "customer"
    ) {
      return { allowed: false, reason: "Not authorized to cancel this job." };
    }
  }

  if (to === "disputed") {
    if (actorKind !== "customer" && actorKind !== "platform_admin") {
      return { allowed: false, reason: "Only the customer or a platform admin can open a dispute." };
    }
  }

  if (to === "correction_requested") {
    if (actorKind !== "customer" && actorKind !== "platform_admin") {
      return { allowed: false, reason: "Only the customer or platform admin may request a correction." };
    }
  }

  return { allowed: true };
}

export function mapRoleToActorKind(
  role: UserRole,
  isDeviceOwner: boolean,
  isAssignedTechnician: boolean
): RepairActorKind | null {
  if (role === "platform_admin") return "platform_admin";
  if (isDeviceOwner) return "customer";
  if (isAssignedTechnician) return "technician";
  return null;
}
