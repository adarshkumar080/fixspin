"use client";

import * as React from "react";
import { useRouter } from "next/navigation";
import { Alert, Button, Card, Input, Label } from "@/components/ui/primitives";

export function PrivacyControlsClient() {
  const router = useRouter();
  const [exportJson, setExportJson] = React.useState<string | null>(null);
  const [confirmPhrase, setConfirmPhrase] = React.useState("");
  const [error, setError] = React.useState<string | null>(null);
  const [busy, setBusy] = React.useState(false);

  async function handleExport() {
    setError(null);
    setBusy(true);
    try {
      const res = await fetch("/api/account/export", { method: "POST" });
      const data = await res.json();
      if (!res.ok) {
        setError((data as { error?: { message?: string } }).error?.message ?? "Export failed.");
        return;
      }
      setExportJson(JSON.stringify(data, null, 2));
    } finally {
      setBusy(false);
    }
  }

  async function handleDelete(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    setBusy(true);
    try {
      const res = await fetch("/api/account/delete", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ confirmPhrase })
      });
      const data = (await res.json()) as { error?: { message?: string } };
      if (!res.ok) {
        setError(data.error?.message ?? "Account deletion failed.");
        return;
      }
      router.push("/login");
      router.refresh();
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="space-y-6">
      {error ? (
        <Alert tone="danger" title="Privacy action error">
          {error}
        </Alert>
      ) : null}

      <Card className="space-y-3">
        <h2 className="text-base font-semibold text-slate-900">Export Your FixSpin Data</h2>
        <p className="text-sm text-slate-600">
          Downloads a JSON summary of your profile, device passports (identifiers masked),
          ownership tenures, and repair jobs. This action is recorded in the audit log.
        </p>
        <Button type="button" onClick={handleExport} disabled={busy}>
          {busy ? "Preparing export..." : "Generate data export"}
        </Button>
        {exportJson ? (
          <pre className="max-h-72 overflow-auto rounded-md border border-slate-200 bg-slate-50 p-3 text-xs text-slate-800">
            {exportJson}
          </pre>
        ) : null}
      </Card>

      <Card className="space-y-4 border-red-200">
        <h2 className="text-base font-semibold text-red-900">
          Delete &amp; Anonymize Account
        </h2>
        <p className="text-sm text-slate-700">
          Anonymizes your profile PII (shown as <strong>Deleted user</strong>), revokes active
          access codes and grants, and preserves only the minimum non-PII repair record data
          needed for other parties&apos; passport integrity.
        </p>
        <form onSubmit={handleDelete} className="space-y-3">
          <div>
            <Label htmlFor="delete-confirm">
              Type <code>DELETE MY ACCOUNT</code> to confirm
            </Label>
            <Input
              id="delete-confirm"
              required
              value={confirmPhrase}
              onChange={(e) => setConfirmPhrase(e.target.value)}
            />
          </div>
          <Button
            type="submit"
            variant="danger"
            disabled={busy || confirmPhrase.trim() !== "DELETE MY ACCOUNT"}
          >
            Anonymize &amp; delete account
          </Button>
        </form>
      </Card>
    </div>
  );
}
