import { redirect } from "next/navigation";
import { isMongoConfigured } from "@/lib/env";
import { getOptionalAuthenticatedActor } from "@/lib/request-context";
import { SetupRequiredBanner } from "@/components/setup-required-banner";
import { PrivacyControlsClient } from "@/components/privacy-controls-client";
import { Alert } from "@/components/ui/primitives";

export const dynamic = "force-dynamic";

export default async function PrivacySettingsPage() {
  if (!isMongoConfigured()) {
    return (
      <div className="space-y-6">
        <h1 className="text-2xl font-bold text-slate-900">Privacy &amp; Data Controls</h1>
        <SetupRequiredBanner context="Privacy & Data Controls" />
      </div>
    );
  }

  const { actor } = await getOptionalAuthenticatedActor();
  if (!actor) {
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
