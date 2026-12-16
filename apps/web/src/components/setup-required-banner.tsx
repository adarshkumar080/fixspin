import { Alert } from "@/components/ui/primitives";

export function SetupRequiredBanner({ context }: { context: string }) {
  return (
    <Alert tone="warning" title="Setup required">
      <p>
        {context} requires Supabase credentials (<code>NEXT_PUBLIC_SUPABASE_URL</code>,{" "}
        <code>NEXT_PUBLIC_SUPABASE_ANON_KEY</code>, and server-side keys in{" "}
        <code>.env.local</code>). See <code>.env.example</code> and{" "}
        <code>docs/DECISIONS.md</code>.
      </p>
    </Alert>
  );
}
