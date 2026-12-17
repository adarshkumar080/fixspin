import Link from "next/link";
import { redirect } from "next/navigation";
import { isMongoConfigured } from "@/lib/env";
import { getOptionalAuthenticatedActor } from "@/lib/request-context";
import { SecondaryEmailSettings } from "@/components/secondary-email-settings";
import { PhoneSettingsCard } from "@/components/phone-settings-card";
import { SetupRequiredBanner } from "@/components/setup-required-banner";
import { Card } from "@/components/ui/primitives";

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

  const [contact, userDoc] = await Promise.all([
    db
      .collection<{ email: string; verifiedAt: Date | null }>("profile_contact_emails")
      .findOne({ userId: actor.id }),
    db
      .collection<{ phoneMasked: string | null }>("users")
      .findOne({ id: actor.id }, { projection: { phoneMasked: 1 } })
  ]);

  return (
    <div className="mx-auto max-w-2xl space-y-6">
      <div>
        <h1 className="text-2xl font-bold text-slate-900">Account settings</h1>
        <p className="mt-1 text-sm text-slate-600">Sign-in email: {actor.email}</p>
      </div>

      <PhoneSettingsCard initialPhoneMasked={userDoc?.phoneMasked ?? null} />

      <SecondaryEmailSettings
        initialEmail={contact?.email ?? null}
        initialVerified={Boolean(contact?.verifiedAt)}
      />

      <Card className="space-y-3">
        <h2 className="text-base font-semibold text-slate-900">Account Tools</h2>
        <div className="grid gap-2 text-sm sm:grid-cols-2">
          <Link
            href="/transfers"
            className="rounded-md border border-slate-200 px-3 py-2.5 font-medium text-slate-800 hover:bg-slate-50"
          >
            Incoming Ownership Transfers →
          </Link>
          <Link
            href="/notifications"
            className="rounded-md border border-slate-200 px-3 py-2.5 font-medium text-slate-800 hover:bg-slate-50"
          >
            Notifications &amp; Warranties →
          </Link>
          <Link
            href="/settings/privacy"
            className="rounded-md border border-slate-200 px-3 py-2.5 font-medium text-slate-800 hover:bg-slate-50"
          >
            Privacy, Data Export &amp; Delete →
          </Link>
          <Link
            href="/pricing"
            className="rounded-md border border-slate-200 px-3 py-2.5 font-medium text-slate-800 hover:bg-slate-50"
          >
            Plans &amp; Billing →
          </Link>
        </div>
      </Card>
    </div>
  );
}
