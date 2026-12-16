"use client";

import * as React from "react";
import { useRouter } from "next/navigation";
import { Alert, Button, Card, Label, Textarea } from "@/components/ui/primitives";

export function CreateRepairForm({
  deviceId,
  grantId
}: {
  deviceId: string;
  grantId: string;
}) {
  const router = useRouter();
  const [intakeNotes, setIntakeNotes] = React.useState("");
  const [error, setError] = React.useState<string | null>(null);
  const [busy, setBusy] = React.useState(false);

  const idemRef = React.useRef<string>(
    typeof crypto !== "undefined" && "randomUUID" in crypto
      ? crypto.randomUUID()
      : `${Date.now()}-${Math.random()}`
  );

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    setBusy(true);
    try {
      const res = await fetch("/api/repairs", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "Idempotency-Key": idemRef.current
        },
        body: JSON.stringify({
          deviceId,
          grantId,
          intakeNotes: intakeNotes.trim()
        })
      });
      const data = (await res.json()) as { jobId?: string; error?: { message?: string } };
      if (!res.ok || !data.jobId) {
        setError(data.error?.message ?? "Could not create repair job.");
        return;
      }
      router.push(`/repairs/${encodeURIComponent(data.jobId)}`);
      router.refresh();
    } finally {
      setBusy(false);
    }
  }

  return (
    <Card>
      <h2 className="text-base font-semibold text-slate-900">Start New Repair Job</h2>
      <p className="mt-1 text-xs text-slate-600">
        Opening a repair job under active grant <code>{grantId.slice(0, 8)}…</code>
      </p>
      <form onSubmit={handleSubmit} className="mt-4 space-y-4">
        {error ? (
          <Alert tone="danger" title="Could not create job">
            {error}
          </Alert>
        ) : null}
        <div>
          <Label htmlFor="intake-notes">Intake condition &amp; reported issue</Label>
          <Textarea
            id="intake-notes"
            required
            minLength={5}
            rows={3}
            placeholder="Describe device intake condition and customer-reported symptoms"
            value={intakeNotes}
            onChange={(e) => setIntakeNotes(e.target.value)}
          />
        </div>
        <Button type="submit" disabled={busy}>
          {busy ? "Creating repair job..." : "Create repair job"}
        </Button>
      </form>
    </Card>
  );
}
