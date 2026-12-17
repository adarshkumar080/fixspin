import { isMongoConfigured } from "@/lib/env";
import { getOptionalAuthenticatedActor } from "@/lib/request-context";
import { ResetPasswordClient } from "@/components/reset-password-client";

export const dynamic = "force-dynamic";

export default async function ResetPasswordPage() {
  const { actor } = await getOptionalAuthenticatedActor();
  return <ResetPasswordClient dbConfigured={isMongoConfigured()} isSignedIn={Boolean(actor)} />;
}
