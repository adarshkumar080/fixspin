import Link from "next/link";
import { redirect } from "next/navigation";
import {
  MESSAGES_EN,
  REPAIR_STATUS_LABELS,
  formatLocalDateTime,
  type RepairStatus
} from "@fixspin/shared";
import { getPublicConfig, isMongoConfigured } from "@/lib/env";
import { getOptionalAuthenticatedActor } from "@/lib/request-context";
import { canViewRepairJob, isCurrentDeviceOwner } from "@/lib/db/permissions";
import { SetupRequiredBanner } from "@/components/setup-required-banner";
import { RepairLifecyclePanel } from "@/components/repair-lifecycle-panel";
import { Alert, Badge, Card } from "@/components/ui/primitives";

export const dynamic = "force-dynamic";

export default async function RepairDetailPage({
  params
}: {
  params: Promise<{ jobId: string }>;
}) {
  const { jobId } = await params;
  const cfg = getPublicConfig();

  if (!isMongoConfigured()) {
    return (
      <div className="space-y-6">
        <h1 className="text-2xl font-bold text-slate-900">Repair Job</h1>
        <SetupRequiredBanner context="Repair job detail" />
      </div>
    );
  }

  const { actor, db } = await getOptionalAuthenticatedActor();
  if (!actor || !db) {
    redirect("/login");
  }

  const job = await db
    .collection<{
      id: string;
      deviceId: string;
      customerId: string;
      technicianId: string | null;
      businessId: string | null;
      status: string;
      intakeNotes: string;
      diagnosisNotes: string | null;
      createdAt: Date;
    }>("repair_jobs")
    .findOne({ id: jobId });

  if (!job || !(await canViewRepairJob(db, job, actor.id, actor.role))) {
    return (
      <div className="space-y-4">
        <Alert tone="danger" title="Repair unavailable">
          {MESSAGES_EN.notFoundOrDenied}
        </Alert>
        <Link href="/repairs" className="text-sm font-semibold text-teal-800 underline">
          Back to Repairs
        </Link>
      </div>
    );
  }

  const [dev, estimates, record, amendments, isOwner] = await Promise.all([
    db
      .collection<{ fixspinId: string; brand: string; model: string }>("devices")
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
    isCurrentDeviceOwner(db, job.deviceId, actor.id)
  ]);

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <p className="font-mono text-xs font-bold text-teal-900">
            {dev?.fixspinId ?? "Device"}
          </p>
          <h1 className="text-2xl font-bold text-slate-900">
            {dev ? `${dev.brand} ${dev.model}` : "Repair Job"}
          </h1>
          <p className="text-xs text-slate-600">
            Opened {formatLocalDateTime(job.createdAt, cfg.timeZone, cfg.locale)}
          </p>
        </div>
        <Badge tone="info">
          {REPAIR_STATUS_LABELS[job.status as RepairStatus] ?? job.status}
        </Badge>
      </div>

      <Card className="space-y-2 text-sm">
        <p>
          <strong>Intake notes:</strong> {job.intakeNotes}
        </p>
        {job.diagnosisNotes ? (
          <p>
            <strong>Diagnosis notes:</strong> {job.diagnosisNotes}
          </p>
        ) : null}
      </Card>

      <RepairLifecyclePanel
        jobId={job.id}
        deviceId={job.deviceId}
        status={job.status}
        isOwner={isOwner}
        isTech={job.technicianId === actor.id}
        isAdmin={actor.role === "platform_admin"}
        estimates={estimates.map((e) => ({
          id: e.id,
          version: e.version,
          labor_amount_paise: e.laborAmountPaise,
          parts_amount_paise: e.partsAmountPaise,
          total_amount_paise: e.totalAmountPaise,
          currency: e.currency,
          notes: e.notes,
          status: e.status,
          created_at: e.createdAt.toISOString()
        }))}
        record={
          record
            ? {
                id: record.id,
                summary: record.summary,
                diagnosis: record.diagnosis,
                work_performed: record.workPerformed,
                total_amount_paise: record.totalAmountPaise,
                currency: record.currency,
                finalized_at: record.finalizedAt.toISOString()
              }
            : null
        }
        amendments={amendments.map((a) => ({
          id: a.id,
          amends_record_id: a.amendsRecordId,
          author_role: a.authorRole,
          reason: a.reason,
          field_diff: a.fieldDiff,
          created_at: a.createdAt.toISOString()
        }))}
        locale={cfg.locale}
      />
    </div>
  );
}
