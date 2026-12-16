import Link from "next/link";
import { redirect } from "next/navigation";
import {
  MESSAGES_EN,
  REPAIR_STATUS_LABELS,
  formatLocalDateTime,
  type RepairStatus
} from "@fixspin/shared";
import { getPublicConfig } from "@/lib/env";
import { getSupabaseServerClient } from "@/lib/supabase/server";
import { SetupRequiredBanner } from "@/components/setup-required-banner";
import { RepairLifecyclePanel } from "@/components/repair-lifecycle-panel";
import { Alert, Badge, Card } from "@/components/ui/primitives";

export default async function RepairDetailPage({
  params
}: {
  params: Promise<{ jobId: string }>;
}) {
  const { jobId } = await params;
  const cfg = getPublicConfig();

  if (!cfg.configured) {
    return (
      <div className="space-y-6">
        <h1 className="text-2xl font-bold text-slate-900">Repair Job</h1>
        <SetupRequiredBanner context="Repair job detail" />
      </div>
    );
  }

  const supabase = await getSupabaseServerClient();
  const {
    data: { user }
  } = (await supabase?.auth.getUser()) ?? { data: { user: null } };

  if (!user) {
    redirect("/login");
  }

  const { data: profile } = await supabase!
    .from("profiles")
    .select("role")
    .eq("id", user.id)
    .maybeSingle();
  const role = (profile?.role as string | undefined) ?? "customer";

  const { data: job } = await supabase!
    .from("repair_jobs")
    .select("*, devices(fixspin_id, brand, model)")
    .eq("id", jobId)
    .maybeSingle();

  if (!job) {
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

  const [{ data: estimates }, { data: record }, { data: amendments }, { data: ownRow }] =
    await Promise.all([
      supabase!
        .from("repair_estimates")
        .select("*")
        .eq("repair_job_id", jobId)
        .order("version", { ascending: false }),
      supabase!
        .from("repair_records")
        .select("*")
        .eq("repair_job_id", jobId)
        .maybeSingle(),
      supabase!
        .from("repair_amendments")
        .select("*")
        .eq("repair_job_id", jobId)
        .order("created_at", { ascending: true }),
      supabase!
        .from("device_ownerships")
        .select("id")
        .eq("device_id", job.device_id as string)
        .eq("owner_id", user.id)
        .is("ended_at", null)
        .maybeSingle()
    ]);

  const dev = job.devices as unknown as {
    fixspin_id: string;
    brand: string;
    model: string;
  } | null;

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <p className="font-mono text-xs font-bold text-teal-900">
            {dev?.fixspin_id ?? "Device"}
          </p>
          <h1 className="text-2xl font-bold text-slate-900">
            {dev ? `${dev.brand} ${dev.model}` : "Repair Job"}
          </h1>
          <p className="text-xs text-slate-600">
            Opened {formatLocalDateTime(job.created_at as string, cfg.timeZone, cfg.locale)}
          </p>
        </div>
        <Badge tone="info">
          {REPAIR_STATUS_LABELS[job.status as RepairStatus] ?? (job.status as string)}
        </Badge>
      </div>

      <Card className="space-y-2 text-sm">
        <p>
          <strong>Intake notes:</strong> {job.intake_notes as string}
        </p>
        {job.diagnosis_notes ? (
          <p>
            <strong>Diagnosis notes:</strong> {job.diagnosis_notes as string}
          </p>
        ) : null}
      </Card>

      <RepairLifecyclePanel
        jobId={job.id as string}
        deviceId={job.device_id as string}
        status={job.status as string}
        isOwner={Boolean(ownRow)}
        isTech={job.technician_id === user.id}
        isAdmin={role === "platform_admin"}
        estimates={(estimates ?? []) as never[]}
        record={(record as never) ?? null}
        amendments={(amendments ?? []) as never[]}
        locale={cfg.locale}
      />
    </div>
  );
}
