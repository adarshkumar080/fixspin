import { redirect } from "next/navigation";
import { getPublicConfig } from "@/lib/env";
import { getSupabaseServerClient } from "@/lib/supabase/server";
import { SetupRequiredBanner } from "@/components/setup-required-banner";
import { PrivacyControlsClient } from "@/components/privacy-controls-client";
import { Alert } from "@/components/ui/primitives";

export default async function PrivacySettingsPage() {
  const cfg = getPublicConfig();
  if (!cfg.configured) {
    return (
      <div className="space-y-6">
        <h1 className="text-2xl font-bold text-slate-900">Privacy &amp; Data Controls</h1>
        <SetupRequiredBanner context="Privacy & Data Controls" />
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

  return (
    <div className="mx-auto max-w-2xl space-y-6">
      <div>
        <h1 className="text-2xl font-bold text-slate-900">Privacy &amp; Data Controls</h1>
        <p className="text-sm text-slate-600">
          Export your FixSpin records or anonymize your personal profile.
        </p>
      </div>

      <Alert tone="info" title="Retention policy notice">
        FixSpin applies data-minimization and anonymization workflows aligned with consent and
        purpose limitation practices; this notice does not constitute legal certification.
      </Alert>

      <PrivacyControlsClient />
    </div>
  );
}
