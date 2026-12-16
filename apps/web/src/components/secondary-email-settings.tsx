"use client";

import * as React from "react";
import { Alert, Button, Card, Input, Label } from "@/components/ui/primitives";

export function SecondaryEmailSettings({
  initialEmail,
  initialVerified
}: {
  initialEmail: string | null;
  initialVerified: boolean;
}) {
  const [backupEmail, setBackupEmail] = React.useState(initialEmail ?? "");
  const [emailInput, setEmailInput] = React.useState(initialVerified ? "" : initialEmail ?? "");
  const [verified, setVerified] = React.useState(initialVerified);
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);
  const [message, setMessage] = React.useState<string | null>(null);
  const handledTokenRef = React.useRef(false);

  React.useEffect(() => {
    const token = new URLSearchParams(window.location.search).get("verify");
    if (!token || handledTokenRef.current) return;
    handledTokenRef.current = true;
    window.history.replaceState({}, "", "/settings/account");
    setBusy(true);
    void fetch("/api/account/secondary-email", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action: "verify", token })
    })
      .then(async (response) => {
        const body = (await response.json().catch(() => null)) as
          | { error?: { message?: string } }
          | null;
        if (!response.ok) {
          setError(body?.error?.message ?? "The verification link is invalid or expired.");
          return;
        }
        setVerified(true);
        setEmailInput("");
        setMessage("Backup contact email verified.");
      })
      .catch(() => setError("Unable to verify that email. Please try again."))
      .finally(() => setBusy(false));
  }, []);

  async function handleAddEmail(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    setMessage(null);
    setBusy(true);
    try {
      const response = await fetch("/api/account/secondary-email", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "start", email: emailInput.trim() })
      });
      const body = (await response.json().catch(() => null)) as
        | { sent?: boolean; error?: { message?: string } }
        | null;
      if (!response.ok || !body?.sent) {
        setError(body?.error?.message ?? "Unable to send a verification email.");
        return;
      }
      setBackupEmail(emailInput.trim().toLowerCase());
      setVerified(false);
      setMessage("Check that email and follow the link to verify your backup contact.");
    } catch {
      setError("Unable to send a verification email. Please try again.");
    } finally {
      setBusy(false);
    }
  }

  async function handleRemove() {
    setError(null);
    setMessage(null);
    setBusy(true);
    try {
      const response = await fetch("/api/account/secondary-email", { method: "DELETE" });
      const body = (await response.json().catch(() => null)) as
        | { removed?: boolean; error?: { message?: string } }
        | null;
      if (!response.ok || !body?.removed) {
        setError(body?.error?.message ?? "Unable to remove the backup email.");
        return;
      }
      setBackupEmail("");
      setEmailInput("");
      setVerified(false);
      setMessage("Backup contact email removed.");
    } catch {
      setError("Unable to remove the backup email. Please try again.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <Card className="space-y-5">
      <div>
        <h2 className="text-lg font-semibold text-slate-900">Backup contact email</h2>
        <p className="mt-1 text-sm text-slate-600">
          You can add one verified backup contact email. It does not work as a sign-in address.
        </p>
      </div>

      {error ? <Alert tone="danger">{error}</Alert> : null}
      {message ? <Alert tone="success">{message}</Alert> : null}

      {verified ? (
        <div className="space-y-3">
          <p className="text-sm text-slate-700">
            Verified backup contact: <span className="font-semibold">{backupEmail}</span>
          </p>
          <Button type="button" variant="secondary" disabled={busy} onClick={() => void handleRemove()}>
            {busy ? "Please wait..." : "Remove backup email"}
          </Button>
        </div>
      ) : (
        <form onSubmit={handleAddEmail} className="space-y-4">
          {backupEmail ? (
            <p className="text-sm text-slate-700">
              Waiting for verification: <span className="font-semibold">{backupEmail}</span>
            </p>
          ) : null}
          <div>
            <Label htmlFor="backup-email">Email address</Label>
            <Input
              id="backup-email"
              type="email"
              autoComplete="email"
              maxLength={254}
              required
              value={emailInput}
              onChange={(event) => setEmailInput(event.target.value)}
            />
          </div>
          <Button type="submit" disabled={busy}>
            {busy ? "Sending..." : backupEmail ? "Resend verification" : "Add backup email"}
          </Button>
        </form>
      )}
    </Card>
  );
}
