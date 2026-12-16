"use client";

import * as React from "react";
import { useRouter } from "next/navigation";
import { Alert, Badge, Button, Card, Input, Label } from "@/components/ui/primitives";

interface TransferItem {
  id: string;
  device_id: string;
  status: string;
  expires_at: string;
  created_at: string;
  devices: { fixspin_id: string; brand: string; model: string } | null;
}

export function TransfersClient({ initialTransfers }: { initialTransfers: TransferItem[] }) {
  const router = useRouter();
  const [token, setToken] = React.useState("");
  const [error, setError] = React.useState<string | null>(null);
  const [success, setSuccess] = React.useState<string | null>(null);
  const [busy, setBusy] = React.useState(false);

  async function handleAccept(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    setSuccess(null);
    setBusy(true);
    try {
      const res = await fetch("/api/transfers/accept", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "accept", token: token.trim() })
      });
      const data = (await res.json()) as { error?: { message?: string } };
      if (!res.ok) {
        setError(data.error?.message ?? "Could not accept transfer.");
        return;
      }
      setSuccess("Device ownership transferred to your account.");
      setToken("");
      router.refresh();
    } finally {
      setBusy(false);
    }
  }

  async function handleCancelOrDispute(transferId: string, action: "cancel" | "dispute") {
    setError(null);
    setBusy(true);
    try {
      const res = await fetch(`/api/transfers/${encodeURIComponent(transferId)}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action,
          ...(action === "dispute"
            ? { reason: "Ownership transfer disputed by party for review" }
            : {})
        })
      });
      const data = (await res.json()) as { error?: { message?: string } };
      if (!res.ok) {
        setError(data.error?.message ?? "Action failed.");
        return;
      }
      router.refresh();
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="space-y-6">
      {error ? (
        <Alert tone="danger" title="Transfer error">
          {error}
        </Alert>
      ) : null}
      {success ? (
        <Alert tone="success" title="Transfer completed">
          {success}
        </Alert>
      ) : null}

      <Card className="space-y-4">
        <h2 className="text-base font-semibold text-slate-900">Accept Incoming Device Transfer</h2>
        <form onSubmit={handleAccept} className="flex flex-wrap items-end gap-3">
          <div className="min-w-64 flex-1">
            <Label htmlFor="transfer-accept-token">Transfer invitation token</Label>
            <Input
              id="transfer-accept-token"
              required
              value={token}
              onChange={(e) => setToken(e.target.value)}
              placeholder="Paste the transfer token provided by the seller"
            />
          </div>
          <Button type="submit" disabled={busy}>
            Accept ownership
          </Button>
        </form>
      </Card>

      <Card className="space-y-3">
        <h2 className="text-base font-semibold text-slate-900">Transfer History</h2>
        {initialTransfers.length === 0 ? (
          <p className="text-sm text-slate-600">No ownership transfers recorded.</p>
        ) : (
          <ul className="space-y-2 text-sm">
            {initialTransfers.map((t) => (
              <li
                key={t.id}
                className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-slate-200 px-3 py-2"
              >
                <div>
                  <p className="font-mono text-xs font-bold text-teal-900">
                    {t.devices?.fixspin_id ?? t.device_id}
                  </p>
                  <p className="font-medium text-slate-900">
                    {t.devices ? `${t.devices.brand} ${t.devices.model}` : "Device Transfer"}
                  </p>
                  <p className="text-xs text-slate-600">
                    Expires {new Date(t.expires_at).toLocaleString()}
                  </p>
                </div>
                <div className="flex items-center gap-2">
                  <Badge tone={t.status === "accepted" ? "success" : "neutral"}>{t.status}</Badge>
                  {t.status === "pending" ? (
                    <>
                      <Button
                        type="button"
                        variant="secondary"
                        className="px-2.5 py-1 text-xs"
                        onClick={() => handleCancelOrDispute(t.id, "cancel")}
                      >
                        Cancel
                      </Button>
                      <Button
                        type="button"
                        variant="danger"
                        className="px-2.5 py-1 text-xs"
                        onClick={() => handleCancelOrDispute(t.id, "dispute")}
                      >
                        Dispute
                      </Button>
                    </>
                  ) : null}
                </div>
              </li>
            ))}
          </ul>
        )}
      </Card>
    </div>
  );
}
