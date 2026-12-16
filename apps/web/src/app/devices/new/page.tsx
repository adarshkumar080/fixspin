import Link from "next/link";
import { redirect } from "next/navigation";
import { getPublicConfig } from "@/lib/env";
import { getSupabaseServerClient } from "@/lib/supabase/server";
import { SetupRequiredBanner } from "@/components/setup-required-banner";
import { RegisterDeviceForm } from "@/components/register-device-form";

export default async function NewDevicePage({
  searchParams
}: {
  searchParams: Promise<{ identifier?: string; modelNumber?: string }>;
}) {
  const cfg = getPublicConfig();
  if (!cfg.configured) {
    return (
      <div className="space-y-6">
        <h1 className="text-2xl font-bold text-slate-900">Register a Device</h1>
        <SetupRequiredBanner context="Device registration" />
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

  return (
    <div className="mx-auto max-w-2xl space-y-6">
      <div className="flex items-center justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold text-slate-900">Register a Device</h1>
          <p className="text-sm text-slate-600">
            Creates an owner-declared record with a server-generated FixSpin ID.
          </p>
        </div>
        <Link href="/devices" className="text-sm font-semibold text-teal-800 underline">
          Back to devices
        </Link>
      </div>

      <RegisterDeviceForm
        initialIdentifier={sp.identifier ?? ""}
        initialModelNumber={sp.modelNumber ?? ""}
      />
    </div>
  );
}
