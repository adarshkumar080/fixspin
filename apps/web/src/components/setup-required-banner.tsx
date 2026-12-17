import { Alert } from "@/components/ui/primitives";

export function SetupRequiredBanner({ context }: { context: string }) {
  return (
    <Alert tone="warning" title="Setup required">
      <p>
        {context} requires a configured MongoDB connection string (<code>MONGODB_URI</code> with
        your Atlas database password and server encryption keys in <code>apps/web/.env.local</code>
        ). See <code>.env.example</code> and <code>README.md</code>.
      </p>
    </Alert>
  );
}
