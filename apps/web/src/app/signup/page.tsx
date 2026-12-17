import { isMongoConfigured } from "@/lib/env";
import { SignupClient } from "@/components/signup-client";

export const dynamic = "force-dynamic";

export default function SignupPage() {
  return <SignupClient dbConfigured={isMongoConfigured()} />;
}
