import { Alert } from "@/components/ui/primitives";
import { SecondaryEmailSettings } from "@/components/secondary-email-settings";
import { SetupRequiredBanner } from "@/components/setup-required-banner";
import { getSupabaseServerClient } from "@/lib/supabase/server";

export default async function AccountSettingsPage() {
  const supabase = await getSupabaseServerClient();
  if (!supabase) {
    return (
      <div className="mx-auto max-w-2xl space-y-6">
        <h1 className="text-2xl font-bold text-slate-900">Account settings</h1>
        <SetupRequiredBanner context="Account settings" />
      </div>
    );
  }

  const { data: userData, error: userError } = await supabase.auth.getUser();
  if (userError || !userData.user) {
    return (
      <div className="mx-auto max-w-2xl space-y-6">
        <h1 className="text-2xl font-bold text-slate-900">Account settings</h1>
        <Alert tone="danger" title="Unable to load account">
          Sign in again to manage your backup contact email.
        </Alert>
      </div>
    );
  }

  const { data: contact, error } = await supabase
    .from("profile_contact_emails")
    .select("email, verified_at")
    .eq("user_id", userData.user.id)
    .maybeSingle();

  return (
    <div className="mx-auto max-w-2xl space-y-6">
      <div>
        <h1 className="text-2xl font-bold text-slate-900">Account settings</h1>
        <p className="mt-1 text-sm text-slate-600">
          Sign-in email: {userData.user.email ?? "Not available"}
        </p>
      </div>
      {error ? (
        <Alert tone="danger" title="Unable to load backup email">
          Try refreshing this page. Your existing account email is unchanged.
        </Alert>
      ) : (
        <SecondaryEmailSettings
          initialEmail={contact?.email ?? null}
          initialVerified={Boolean(contact?.verified_at)}
        />
      )}
    </div>
  );
}
