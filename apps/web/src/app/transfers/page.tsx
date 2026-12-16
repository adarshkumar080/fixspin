import { redirect } from "next/navigation";
import { getPublicConfig } from "@/lib/env";
import { getSupabaseServerClient } from "@/lib/supabase/server";
import { SetupRequiredBanner } from "@/components/setup-required-banner";
import { TransfersClient } from "@/components/transfers-client";

export default async function TransfersPage() {
  const cfg = getPublicConfig();
  if (!cfg.configured) {
    return (
      <div className="space-y-6">
        <h1 className="text-2xl font-bold text-slate-900">Ownership Transfers</h1>
        <SetupRequiredBanner context="Ownership transfers" />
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

  const { data: transfers } = await supabase!
    .from("ownership_transfers")
    .select("id, device_id, status, expires_at, created_at, devices(fixspin_id, brand, model)")
    .order("created_at", { ascending: false })
    .limit(25);

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-bold text-slate-900">Ownership Transfers</h1>
        <p className="text-sm text-slate-600">
          Accept incoming device transfers or manage your initiated transfer invitations.
        </p>
      </div>

      <TransfersClient initialTransfers={(transfers ?? []) as never[]} />
    </div>
  );
}
