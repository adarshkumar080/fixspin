import { redirect } from "next/navigation";
import { getPublicConfig } from "@/lib/env";
import { getSupabaseServerClient } from "@/lib/supabase/server";
import { SetupRequiredBanner } from "@/components/setup-required-banner";
import { AdminDisputeQueue } from "@/components/admin-dispute-queue";
import { Alert, Card } from "@/components/ui/primitives";

export default async function AdminPage() {
  const cfg = getPublicConfig();
  if (!cfg.configured) {
    return (
      <div className="space-y-6">
        <h1 className="text-2xl font-bold text-slate-900">Platform Admin Review Queue</h1>
        <SetupRequiredBanner context="Admin review queue" />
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

  if (profile?.role !== "platform_admin") {
    return (
      <Alert tone="danger" title="Permission denied">
        This review queue is restricted to platform administrators.
      </Alert>
    );
  }

  const [{ data: disputes }, { data: stats }] = await Promise.all([
    supabase!
      .from("disputes")
      .select("id, device_id, repair_job_id, reason, status, resolution_notes, created_at, devices(fixspin_id, brand, model)")
      .order("created_at", { ascending: false })
      .limit(30),
    supabase!.rpc("get_platform_aggregate_stats", { p_actor_id: user.id })
  ]);

  const agg = (stats ?? null) as {
    activeDevices?: number;
    finalizedRepairs?: number;
    openDisputes?: number;
  } | null;

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-bold text-slate-900">Platform Admin Review Queue</h1>
        <p className="text-sm text-slate-600">
          Privacy-safe aggregate counts and audited dispute resolution.
        </p>
      </div>

      {agg ? (
        <div className="grid gap-4 sm:grid-cols-3">
          <Card>
            <p className="text-xs text-slate-600">Active Devices</p>
            <p className="text-2xl font-bold text-slate-900">{agg.activeDevices ?? 0}</p>
          </Card>
          <Card>
            <p className="text-xs text-slate-600">Finalized Repairs</p>
            <p className="text-2xl font-bold text-slate-900">{agg.finalizedRepairs ?? 0}</p>
          </Card>
          <Card>
            <p className="text-xs text-slate-600">Open Disputes</p>
            <p className="text-2xl font-bold text-slate-900">{agg.openDisputes ?? 0}</p>
          </Card>
        </div>
      ) : null}

      <AdminDisputeQueue initialDisputes={(disputes ?? []) as never[]} />
    </div>
  );
}
