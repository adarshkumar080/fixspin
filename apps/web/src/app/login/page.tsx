import { isMongoConfigured } from "@/lib/env";
import { LoginClient } from "@/components/login-client";

export const dynamic = "force-dynamic";

export default function LoginPage() {
  return <LoginClient dbConfigured={isMongoConfigured()} />;
}
