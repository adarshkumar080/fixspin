import Link from "next/link";
import { redirect } from "next/navigation";
import {
  REPAIR_STATUS_LABELS,
  formatLocalDateTime,
  type RepairStatus
} from "@fixspin/shared";
import { getPublicConfig } from "@/lib/env";
import { getSupabaseServerClient } from "@/lib/supabase/server";
import { SetupRequiredBanner } from "@/components/setup-required-banner";
import { CreateRepairForm } from "@/components/create-repair-form";
import { Badge, Card } from "@/components/ui/primitives";

export default async function RepairsPage({
  searchParams
}: {
  searchParams: Promise<{ deviceId?: string; grantId?: string }>;
}) {
  const cfg = getPublicConfig();
  if (!cfg.configured) {
    return (
      <div className="space-y-6">
        <h1 className="text-2xl font-bold text-slate-900">Repairs</h1>
        <SetupRequiredBanner context="Repair workspace" />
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

  const sp = await searchParams;
  const { data: jobs } = await supabase!
    .from("repair_jobs")
    .select("id, status, intake_notes, created_at, devices(fixspin_id, brand, model)")
    .order("created_at", { ascending: false })
    .limit(25);

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-bold text-slate-900">Repair Workspace</h1>
        <p className="text-sm text-slate-600">
          Track active repairs, review INR estimates, and inspect completed repair records.
        </p>
      </div>

      {sp.deviceId && sp.grantId ? (
        <CreateRepairForm deviceId={sp.deviceId} grantId={sp.grantId} />
      ) : null}

      {!jobs || jobs.length === 0 ? (
        <Card>
          <p className="text-sm font-medium text-slate-800">No repair jobs found.</p>
          <p className="mt-1 text-sm text-slate-600">
            Customers see repairs on their registered devices here. Technicians can open a device
            from the{" "}
            <Link href="/shop" className="font-semibold text-teal-800 underline">
              Technician &amp; Shop Portal
            </Link>{" "}
            to start a repair job.
          </p>
        </Card>
      ) : (
        <div className="space-y-3">
          {jobs.map((job) => {
            const dev = job.devices as unknown as {
              fixspin_id: string;
              brand: string;
              model: string;
            } | null;
            return (
              <Card key={job.id as string} className="flex flex-wrap items-center justify-between gap-3">
                <div>
                  <p className="font-mono text-xs font-bold text-teal-900">
                    {dev?.fixspin_id ?? "Device"}
                  </p>
                  <h2 className="text-base font-semibold text-slate-900">
                    {dev ? `${dev.brand} ${dev.model}` : "Repair Job"}
                  </h2>
                  <p className="mt-1 text-sm text-slate-600">{job.intake_notes as string}</p>
                  <p className="mt-1 text-xs text-slate-500">
                    Opened {formatLocalDateTime(job.created_at as string, cfg.timeZone, cfg.locale)}
                  </p>
                </div>
                <div className="flex items-center gap-3">
                  <Badge tone="info">
                    {REPAIR_STATUS_LABELS[job.status as RepairStatus] ?? (job.status as string)}
                  </Badge>
                  <Link
                    href={`/repairs/${encodeURIComponent(job.id as string)}`}
                    className="rounded-md border border-slate-300 bg-white px-3 py-1.5 text-sm font-semibold text-slate-900 hover:bg-slate-50"
                  >
                    Open job
                  </Link>
                </div>
              </Card>
            );
          })}
        </div>
      )}
    </div>
  );
}
