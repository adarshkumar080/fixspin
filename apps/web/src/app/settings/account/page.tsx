import { redirect } from "next/navigation";
import { isMongoConfigured } from "@/lib/env";
import { getOptionalAuthenticatedActor } from "@/lib/request-context";
import { SecondaryEmailSettings } from "@/components/secondary-email-settings";
import { SetupRequiredBanner } from "@/components/setup-required-banner";

export const dynamic = "force-dynamic";

export default async function AccountSettingsPage() {
  if (!isMongoConfigured()) {
    return (
      <div className="mx-auto max-w-2xl space-y-6">
        <h1 className="text-2xl font-bold text-slate-900">Account settings</h1>
        <SetupRequiredBanner context="Account settings" />
      </div>
    );
  }

  const { actor, db } = await getOptionalAuthenticatedActor();
  if (!actor || !db) {
    redirect("/login");
  }

  const contact = await db
    .collection<{ email: string; verifiedAt: Date | null }>("profile_contact_emails")
    .findOne({ userId: actor.id });

  return (
    <div className="mx-auto max-w-2xl space-y-6">
      <div>
        <h1 className="text-2xl font-bold text-slate-900">Account settings</h1>
        <p className="mt-1 text-sm text-slate-600">Sign-in email: {actor.email}</p>
      </div>
      <SecondaryEmailSettings
        initialEmail={contact?.email ?? null}
        initialVerified={Boolean(contact?.verifiedAt)}
      />
    </div>
  );
}
