import { NextResponse } from "next/server";
import { AppError, ERROR_CODES } from "@fixspin/shared";
import {
  getRequestId,
  requireAuthenticatedActor,
  toErrorResponse
} from "@/lib/request-context";
import { canViewRepairJob } from "@/lib/db/permissions";

export async function GET(
  req: Request,
  context: { params: Promise<{ jobId: string }> }
) {
  const requestId = getRequestId(req);
  try {
    const { jobId } = await context.params;
    const { actor, db } = await requireAuthenticatedActor(req);

    const job = await db
      .collection<{
        id: string;
        deviceId: string;
        customerId: string;
        technicianId: string | null;
        businessId: string | null;
        grantId: string;
        status: string;
        intakeNotes: string;
        diagnosisNotes: string | null;
        completionNotes: string | null;
        currency: string;
        finalizedAt: Date | null;
        createdAt: Date;
        updatedAt: Date;
      }>("repair_jobs")
      .findOne({ id: jobId });

    if (!job || !(await canViewRepairJob(db, job, actor.id, actor.role))) {
      throw new AppError(ERROR_CODES.NOT_FOUND_OR_DENIED, "Not found or access not granted.", 404);
    }

    const [device, estimates, approvals, record, parts, amendments, disputes] = await Promise.all([
      db
        .collection<{ fixspinId: string; brand: string; model: string; category: string }>("devices")
        .findOne({ id: job.deviceId }),
      db
        .collection<{
          id: string;
          version: number;
          laborAmountPaise: number;
          partsAmountPaise: number;
          totalAmountPaise: number;
          currency: string;
          notes: string | null;
          status: string;
          createdAt: Date;
        }>("repair_estimates")
        .find({ repairJobId: jobId })
        .sort({ version: -1 })
        .toArray(),
      db
        .collection("repair_approvals")
        .find({ repairJobId: jobId })
        .sort({ decidedAt: -1 })
        .toArray(),
      db
        .collection<{
          id: string;
          summary: string;
          diagnosis: string;
          workPerformed: string;
          totalAmountPaise: number;
          currency: string;
          finalizedAt: Date;
        }>("repair_records")
        .findOne({ repairJobId: jobId }),
      db
        .collection("repair_parts")
        .find({ repairJobId: jobId })
        .sort({ createdAt: 1 })
        .toArray(),
      db
        .collection<{
          id: string;
          amendsRecordId: string;
          authorRole: string;
          reason: string;
          fieldDiff: Record<string, { from: string; to: string }>;
          createdAt: Date;
        }>("repair_amendments")
        .find({ repairJobId: jobId })
        .sort({ createdAt: 1 })
        .toArray(),
      db
        .collection("disputes")
        .find({ repairJobId: jobId })
        .sort({ createdAt: -1 })
        .toArray()
    ]);

    return NextResponse.json(
      {
        job: {
          id: job.id,
          device_id: job.deviceId,
          customer_id: job.customerId,
          technician_id: job.technicianId,
          business_id: job.businessId,
          status: job.status,
          intake_notes: job.intakeNotes,
          diagnosis_notes: job.diagnosisNotes,
          completion_notes: job.completionNotes,
          created_at: job.createdAt.toISOString(),
          devices: device
            ? {
                fixspin_id: device.fixspinId,
                brand: device.brand,
                model: device.model,
                category: device.category
              }
            : null
        },
        estimates: estimates.map((e) => ({
          id: e.id,
          version: e.version,
          labor_amount_paise: e.laborAmountPaise,
          parts_amount_paise: e.partsAmountPaise,
          total_amount_paise: e.totalAmountPaise,
          currency: e.currency,
          notes: e.notes,
          status: e.status,
          created_at: e.createdAt.toISOString()
        })),
        approvals,
        record: record
          ? {
              id: record.id,
              summary: record.summary,
              diagnosis: record.diagnosis,
              work_performed: record.workPerformed,
              total_amount_paise: record.totalAmountPaise,
              currency: record.currency,
              finalized_at: record.finalizedAt.toISOString()
            }
          : null,
        parts,
        amendments: amendments.map((a) => ({
          id: a.id,
          amends_record_id: a.amendsRecordId,
          author_role: a.authorRole,
          reason: a.reason,
          field_diff: a.fieldDiff,
          created_at: a.createdAt.toISOString()
        })),
        disputes
      },
      { headers: { "x-request-id": requestId } }
    );
  } catch (err) {
    return toErrorResponse(err, requestId);
  }
}
