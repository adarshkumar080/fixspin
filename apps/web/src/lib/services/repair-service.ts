import { randomUUID } from "node:crypto";
import type { Db } from "mongodb";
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
  canTransitionRepairStatus,
  type RepairStatus,
  type UserRole
} from "@fixspin/shared";
import { runInMongoTransaction } from "@/lib/db/mongo";
import { writeAuditLog } from "@/lib/db/audit";
import {
  isActiveBusinessMember,
  isCurrentDeviceOwner
} from "@/lib/db/permissions";
import { createMongoIdempotencyStore, withIdempotency } from "@/lib/services/idempotency";

export async function createRepairJobInMongo(args: {
  db: Db;
  actorId: string;
  actorRole: UserRole;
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
  const store = createMongoIdempotencyStore(args.db);

  return withIdempotency({
    store,
    actorId: args.actorId,
    endpoint: "POST:/api/repairs",
    idempotencyKey: args.idempotencyKey,
    payload: input,
    execute: async () => {
      const jobId = await runInMongoTransaction(async (txDb, session) => {
        const opts = session ? { session } : undefined;
        const now = new Date();

        const grant = await txDb
          .collection<{
            id: string;
            deviceId: string;
            granteeType: string;
            granteeId: string;
            scope: string[];
          }>("access_grants")
          .findOne(
            {
              id: input.grantId,
              deviceId: input.deviceId,
              revokedAt: null,
              expiresAt: { $gt: now },
              scope: "create_repair"
            },
            opts
          );

        if (!grant) {
          throw new AppError(
            ERROR_CODES.FORBIDDEN,
            "FORBIDDEN: Active create_repair grant is required.",
            403
          );
        }

        let techId: string;
        let businessId: string | null;

        if (grant.granteeType === "user") {
          if (grant.granteeId !== args.actorId) {
            throw new AppError(
              ERROR_CODES.FORBIDDEN,
              "FORBIDDEN: Grant belongs to another technician.",
              403
            );
          }
          techId = args.actorId;
          businessId = null;
        } else {
          if (!(await isActiveBusinessMember(txDb, grant.granteeId, args.actorId))) {
            throw new AppError(
              ERROR_CODES.FORBIDDEN,
              "FORBIDDEN: Not an active member of the granted shop.",
              403
            );
          }
          businessId = grant.granteeId;
          if (input.technicianId) {
            if (!(await isActiveBusinessMember(txDb, grant.granteeId, input.technicianId))) {
              throw new AppError(
                ERROR_CODES.FORBIDDEN,
                "FORBIDDEN: Assigned technician is not an active shop member.",
                403
              );
            }
            techId = input.technicianId;
          } else {
            techId = args.actorId;
          }
        }

        const ownerRow = await txDb
          .collection<{ ownerId: string }>("device_ownerships")
          .findOne({ deviceId: input.deviceId, endedAt: null }, opts);

        if (!ownerRow) {
          throw new AppError(ERROR_CODES.NOT_FOUND_OR_DENIED, "Device has no active owner.", 404);
        }

        const id = randomUUID();
        await txDb.collection("repair_jobs").insertOne(
          {
            _id: id as unknown as never,
            id,
            deviceId: input.deviceId,
            customerId: ownerRow.ownerId,
            technicianId: techId,
            businessId,
            grantId: input.grantId,
            status: "created",
            intakeNotes: input.intakeNotes.trim(),
            diagnosisNotes: null,
            completionNotes: null,
            currency: "INR",
            finalizedAt: null,
            createdAt: now,
            updatedAt: now
          },
          opts
        );

        await writeAuditLog(
          txDb,
          {
            actorId: args.actorId,
            actorRole: args.actorRole,
            action: "repair_job.created",
            targetType: "repair_job",
            targetId: id,
            requestId: args.requestId,
            metadata: { device_id: input.deviceId, grant_id: input.grantId }
          },
          session
        );

        return id;
      });

      return {
        statusCode: 201,
        body: { jobId }
      };
    }
  });
}

export async function transitionRepairJobInMongo(args: {
  db: Db;
  actorId: string;
  actorRole: UserRole;
  jobId: string;
  action: string;
  rawPayload: unknown;
  requestId: string;
}) {
  return runInMongoTransaction(async (txDb, session) => {
    const opts = session ? { session } : undefined;
    const now = new Date();

    const job = await txDb
      .collection<{
        id: string;
        deviceId: string;
        customerId: string;
        technicianId: string | null;
        businessId: string | null;
        status: RepairStatus;
        intakeNotes: string;
        diagnosisNotes: string | null;
      }>("repair_jobs")
      .findOne({ id: args.jobId }, opts);

    if (!job) {
      throw new AppError(ERROR_CODES.NOT_FOUND_OR_DENIED, "Not found or access not granted.", 404);
    }

    const isOwner = await isCurrentDeviceOwner(txDb, job.deviceId, args.actorId);
    const isTech = job.technicianId === args.actorId;
    const isAdmin = args.actorRole === "platform_admin";
    const actorKind = isAdmin ? "platform_admin" : isOwner ? "customer" : isTech ? "technician" : null;

    const targetStatusByAction: Record<string, RepairStatus> = {
      diagnose: "diagnosed",
      send_estimate: "estimate_sent",
      approve_estimate: "approved",
      reject_estimate: "rejected",
      start_work: "in_progress",
      complete: "completed",
      confirm: "customer_confirmed",
      cancel: "cancelled",
      request_correction: "correction_requested",
      dispute: "disputed"
    };

    const nextStatus = targetStatusByAction[args.action];
    if (!nextStatus) {
      throw new AppError(ERROR_CODES.VALIDATION_ERROR, "Unsupported repair action.", 400);
    }

    if (!actorKind) {
      throw new AppError(ERROR_CODES.FORBIDDEN, "Not authorized to modify this repair job.", 403);
    }

    const transitionCheck = canTransitionRepairStatus({
      from: job.status,
      to: nextStatus,
      actorKind
    });
    if (!transitionCheck.allowed) {
      const statusCode = transitionCheck.reason?.includes("Only") ? 403 : 409;
      const errCode =
        statusCode === 403 ? ERROR_CODES.FORBIDDEN : ERROR_CODES.ILLEGAL_TRANSITION;
      throw new AppError(
        errCode,
        transitionCheck.reason ?? "Illegal repair status transition.",
        statusCode
      );
    }

    let recordId: string | null = null;
    let disputeId: string | null = null;

    if (args.action === "diagnose") {
      const p = DiagnoseRepairInputSchema.safeParse(args.rawPayload);
      if (!p.success) {
        throw new AppError(
          ERROR_CODES.VALIDATION_ERROR,
          p.error.issues[0]?.message ?? "Diagnosis notes are required.",
          400
        );
      }
      await txDb.collection("repair_jobs").updateOne(
        { id: args.jobId },
        {
          $set: {
            status: "diagnosed",
            diagnosisNotes: p.data.diagnosisNotes.trim(),
            updatedAt: now
          }
        },
        opts
      );
    } else if (args.action === "send_estimate") {
      const p = SendEstimateInputSchema.safeParse(args.rawPayload);
      if (!p.success) {
        throw new AppError(
          ERROR_CODES.VALIDATION_ERROR,
          p.error.issues[0]?.message ?? "Invalid estimate.",
          400
        );
      }
      await txDb.collection("repair_estimates").updateMany(
        { repairJobId: args.jobId, status: { $in: ["sent", "rejected"] } },
        { $set: { status: "superseded" } },
        opts
      );

      const latest = await txDb
        .collection<{ version: number }>("repair_estimates")
        .findOne({ repairJobId: args.jobId }, { sort: { version: -1 }, ...(opts ?? {}) });
      const nextVersion = (latest?.version ?? 0) + 1;
      const estimateId = randomUUID();

      await txDb.collection("repair_estimates").insertOne(
        {
          _id: estimateId as unknown as never,
          id: estimateId,
          repairJobId: args.jobId,
          version: nextVersion,
          createdBy: args.actorId,
          laborAmountPaise: p.data.laborAmountPaise,
          partsAmountPaise: p.data.partsAmountPaise,
          totalAmountPaise: p.data.laborAmountPaise + p.data.partsAmountPaise,
          currency: p.data.currency || "INR",
          lineItems: p.data.lineItems,
          notes: p.data.notes?.trim() || null,
          status: "sent",
          sentAt: now,
          createdAt: now
        },
        opts
      );

      await txDb.collection("repair_jobs").updateOne(
        { id: args.jobId },
        { $set: { status: "estimate_sent", updatedAt: now } },
        opts
      );

      const notifId = randomUUID();
      await txDb.collection("notifications").insertOne(
        {
          _id: notifId as unknown as never,
          id: notifId,
          userId: job.customerId,
          eventType: "estimate_sent",
          title: "Repair estimate ready for approval",
          body: "A new itemized repair estimate has been submitted for your review.",
          targetUrl: `/repairs/${args.jobId}`,
          readAt: null,
          createdAt: now
        },
        opts
      );
    } else if (args.action === "approve_estimate" || args.action === "reject_estimate") {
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

      const estimate = await txDb.collection<{ id: string }>("repair_estimates").findOne(
        {
          id: p.data.estimateId,
          repairJobId: args.jobId,
          status: "sent"
        },
        opts
      );
      if (!estimate) {
        throw new AppError(ERROR_CODES.NOT_FOUND_OR_DENIED, "Active sent estimate not found.", 404);
      }

      const approvalId = randomUUID();
      await txDb.collection("repair_approvals").insertOne(
        {
          _id: approvalId as unknown as never,
          id: approvalId,
          repairJobId: args.jobId,
          estimateId: estimate.id,
          customerId: args.actorId,
          decision,
          reason: p.data.reason?.trim() || null,
          decidedAt: now
        },
        opts
      );

      await txDb
        .collection("repair_estimates")
        .updateOne({ id: estimate.id }, { $set: { status: decision } }, opts);

      await txDb
        .collection("repair_jobs")
        .updateOne({ id: args.jobId }, { $set: { status: decision, updatedAt: now } }, opts);
    } else if (args.action === "start_work") {
      await txDb
        .collection("repair_jobs")
        .updateOne({ id: args.jobId }, { $set: { status: "in_progress", updatedAt: now } }, opts);
    } else if (args.action === "complete") {
      const p = CompleteRepairInputSchema.safeParse(args.rawPayload);
      if (!p.success) {
        throw new AppError(
          ERROR_CODES.VALIDATION_ERROR,
          p.error.issues[0]?.message ?? "Completion summary and work performed are required.",
          400
        );
      }

      const approvedEstimate = await txDb
        .collection<{ totalAmountPaise: number; currency: string }>("repair_estimates")
        .findOne(
          { repairJobId: args.jobId, status: "approved" },
          { sort: { version: -1 }, ...(opts ?? {}) }
        );
      if (!approvedEstimate) {
        throw new AppError(
          ERROR_CODES.ILLEGAL_TRANSITION,
          "Approved estimate required before completion.",
          409
        );
      }

      await txDb.collection("repair_jobs").updateOne(
        { id: args.jobId },
        {
          $set: {
            status: "completed",
            completionNotes: p.data.workPerformed.trim(),
            finalizedAt: now,
            updatedAt: now
          }
        },
        opts
      );

      recordId = randomUUID();
      await txDb.collection("repair_records").insertOne(
        {
          _id: recordId as unknown as never,
          id: recordId,
          repairJobId: args.jobId,
          deviceId: job.deviceId,
          authorId: args.actorId,
          businessId: job.businessId,
          summary: p.data.summary.trim(),
          diagnosis: job.diagnosisNotes ?? job.intakeNotes,
          workPerformed: p.data.workPerformed.trim(),
          totalAmountPaise: approvedEstimate.totalAmountPaise,
          currency: approvedEstimate.currency,
          finalizedAt: now,
          createdAt: now
        },
        opts
      );

      if (p.data.parts.length > 0) {
        await txDb.collection("repair_parts").insertMany(
          p.data.parts.map((part) => {
            const id = randomUUID();
            return {
              _id: id as unknown as never,
              id,
              repairJobId: args.jobId,
              partName: part.partName,
              partGrade: part.partGrade,
              quantity: part.quantity,
              unitPricePaise: part.unitPricePaise,
              warrantyMonths: part.warrantyMonths,
              createdAt: now
            };
          }),
          opts
        );
      }

      if (p.data.warrantyDurationDays > 0) {
        const warrantyId = randomUUID();
        const endsAt = new Date(now.getTime() + p.data.warrantyDurationDays * 86_400_000);
        await txDb.collection("repair_warranties").insertOne(
          {
            _id: warrantyId as unknown as never,
            id: warrantyId,
            repairRecordId: recordId,
            coverageSummary: p.data.warrantySummary?.trim() || "Standard repair warranty",
            durationDays: p.data.warrantyDurationDays,
            startsAt: now,
            endsAt,
            createdAt: now
          },
          opts
        );
      }

      const notifId = randomUUID();
      await txDb.collection("notifications").insertOne(
        {
          _id: notifId as unknown as never,
          id: notifId,
          userId: job.customerId,
          eventType: "repair_completed",
          title: "Repair completed — confirmation requested",
          body: "Your technician marked the repair complete. Please inspect and confirm.",
          targetUrl: `/repairs/${args.jobId}`,
          readAt: null,
          createdAt: now
        },
        opts
      );
    } else if (args.action === "confirm") {
      await txDb.collection("repair_jobs").updateOne(
        { id: args.jobId },
        { $set: { status: "customer_confirmed", updatedAt: now } },
        opts
      );
    } else if (args.action === "cancel") {
      await txDb
        .collection("repair_jobs")
        .updateOne({ id: args.jobId }, { $set: { status: "cancelled", updatedAt: now } }, opts);
    } else if (args.action === "request_correction") {
      await txDb.collection("repair_jobs").updateOne(
        { id: args.jobId },
        { $set: { status: "correction_requested", updatedAt: now } },
        opts
      );
    } else if (args.action === "dispute") {
      const raw = (args.rawPayload ?? {}) as { reason?: string };
      if (!raw.reason || raw.reason.trim().length < 10) {
        throw new AppError(
          ERROR_CODES.VALIDATION_ERROR,
          "Please provide a dispute reason of at least 10 characters.",
          400
        );
      }
      await txDb
        .collection("repair_jobs")
        .updateOne({ id: args.jobId }, { $set: { status: "disputed", updatedAt: now } }, opts);

      disputeId = randomUUID();
      await txDb.collection("disputes").insertOne(
        {
          _id: disputeId as unknown as never,
          id: disputeId,
          deviceId: job.deviceId,
          repairJobId: args.jobId,
          openedBy: args.actorId,
          reason: raw.reason.trim(),
          status: "open",
          resolutionNotes: null,
          resolvedBy: null,
          resolvedAt: null,
          createdAt: now,
          updatedAt: now
        },
        opts
      );
    }

    await writeAuditLog(
      txDb,
      {
        actorId: args.actorId,
        actorRole: args.actorRole,
        action: `repair_job.${args.action}`,
        targetType: "repair_job",
        targetId: args.jobId,
        requestId: args.requestId,
        metadata: { from_status: job.status, dispute_id: disputeId }
      },
      session
    );

    return { jobId: args.jobId, action: args.action, recordId, disputeId };
  });
}

export async function submitAmendmentInMongo(args: {
  db: Db;
  actorId: string;
  actorRole: UserRole;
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

  const record = await args.db
    .collection<{ id: string; repairJobId: string; authorId: string }>("repair_records")
    .findOne({ id: input.repairRecordId });

  if (!record) {
    throw new AppError(ERROR_CODES.NOT_FOUND_OR_DENIED, "Not found or access not granted.", 404);
  }

  if (record.authorId !== args.actorId && args.actorRole !== "platform_admin") {
    throw new AppError(
      ERROR_CODES.FORBIDDEN,
      "Only original technician or platform_admin may amend finalized repair records.",
      403
    );
  }

  const amendmentId = randomUUID();
  await args.db.collection("repair_amendments").insertOne({
    _id: amendmentId as unknown as never,
    id: amendmentId,
    amendsRecordId: input.repairRecordId,
    repairJobId: record.repairJobId,
    authorId: args.actorId,
    authorRole: args.actorRole,
    reason: input.reason.trim(),
    fieldDiff: input.fieldDiff,
    createdAt: new Date()
  });

  await writeAuditLog(args.db, {
    actorId: args.actorId,
    actorRole: args.actorRole,
    action: "repair_record.amended",
    targetType: "repair_amendment",
    targetId: amendmentId,
    requestId: args.requestId,
    metadata: { amends_record_id: input.repairRecordId }
  });

  return { amendmentId };
}

export async function openDisputeInMongo(args: {
  db: Db;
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
    const res = await transitionRepairJobInMongo({
      db: args.db,
      actorId: args.actorId,
      actorRole: args.actorRole,
      jobId: input.repairJobId,
      action: "dispute",
      rawPayload: { reason: input.reason },
      requestId: args.requestId
    });
    return { disputeId: String(res.disputeId) };
  }

  const isOwner = await isCurrentDeviceOwner(args.db, input.deviceId, args.actorId);
  if (!isOwner && args.actorRole !== "platform_admin") {
    throw new AppError(ERROR_CODES.FORBIDDEN, "Unable to open dispute for this device.", 403);
  }

  const now = new Date();
  const disputeId = randomUUID();
  await args.db.collection("disputes").insertOne({
    _id: disputeId as unknown as never,
    id: disputeId,
    deviceId: input.deviceId,
    repairJobId: null,
    openedBy: args.actorId,
    reason: input.reason.trim(),
    status: "open",
    resolutionNotes: null,
    resolvedBy: null,
    resolvedAt: null,
    createdAt: now,
    updatedAt: now
  });

  await writeAuditLog(args.db, {
    actorId: args.actorId,
    actorRole: args.actorRole,
    action: "dispute.opened",
    targetType: "dispute",
    targetId: disputeId,
    requestId: args.requestId,
    metadata: { device_id: input.deviceId }
  });

  return { disputeId };
}

export async function resolveDisputeInMongo(args: {
  db: Db;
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
  const now = new Date();

  const updated = await args.db
    .collection<{ id: string; status: string; resolvedAt: Date }>("disputes")
    .findOneAndUpdate(
      { id: args.disputeId },
      {
        $set: {
          status: input.status,
          resolutionNotes: input.resolutionNotes,
          resolvedBy: args.actorId,
          resolvedAt: now,
          updatedAt: now
        }
      },
      { returnDocument: "after" }
    );

  if (!updated) {
    throw new AppError(ERROR_CODES.NOT_FOUND_OR_DENIED, "Dispute not found.", 404);
  }

  await writeAuditLog(args.db, {
    actorId: args.actorId,
    actorRole: args.actorRole,
    action: `dispute.${input.status}`,
    targetType: "dispute",
    targetId: updated.id,
    requestId: args.requestId,
    metadata: { status: input.status }
  });

  return {
    id: updated.id,
    status: updated.status,
    resolved_at: updated.resolvedAt.toISOString()
  };
}
