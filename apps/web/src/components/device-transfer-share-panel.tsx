"use client";

import * as React from "react";
import { useRouter } from "next/navigation";
import { Alert, Badge, Button, Card, Input, Label, Select } from "@/components/ui/primitives";

interface ShareLinkItem {
  id: string;
  scope: string[];
  expires_at: string;
  revoked_at: string | null;
}

export function DeviceTransferSharePanel({
  deviceId,
  initialShareLinks
}: {
  deviceId: string;
  initialShareLinks: ShareLinkItem[];
}) {
  const router = useRouter();
  const [links, setLinks] = React.useState<ShareLinkItem[]>(initialShareLinks);
  const [toEmail, setToEmail] = React.useState("");
  const [expiryDays, setExpiryDays] = React.useState(7);
  const [transferToken, setTransferToken] = React.useState<string | null>(null);

  const [shareHours, setShareHours] = React.useState(72);
  const [includeRepairs, setIncludeRepairs] = React.useState(true);
  const [createdShareUrl, setCreatedShareUrl] = React.useState<string | null>(null);

  const [error, setError] = React.useState<string | null>(null);
  const [busy, setBusy] = React.useState(false);

  async function handleTransfer(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    setBusy(true);
    try {
      const res = await fetch("/api/transfers", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ deviceId, toEmail: toEmail.trim(), expiryDays })
      });
      const data = (await res.json()) as {
        inviteToken?: string;
        error?: { message?: string };
      };
      if (!res.ok || !data.inviteToken) {
        setError(data.error?.message ?? "Could not initiate transfer.");
        return;
      }
      setTransferToken(data.inviteToken);
      setToEmail("");
      router.refresh();
    } finally {
      setBusy(false);
    }
  }

  async function handleCreateShareLink() {
    setError(null);
    setBusy(true);
    try {
      const scope = includeRepairs ? ["view_passport", "view_repairs"] : ["view_passport"];
      const res = await fetch("/api/share-links", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ deviceId, scope, expiresInHours: shareHours })
      });
      const data = (await res.json()) as {
        id?: string;
        shareToken?: string;
        expiresAt?: string;
        scope?: string[];
        error?: { message?: string };
      };
      if (!res.ok || !data.shareToken) {
        setError(data.error?.message ?? "Could not create share link.");
        return;
      }
      const origin = typeof window !== "undefined" ? window.location.origin : "";
      setCreatedShareUrl(`${origin}/share/${encodeURIComponent(data.shareToken)}`);
      if (data.id && data.expiresAt && data.scope) {
        setLinks((prev) => [
          { id: data.id!, scope: data.scope!, expires_at: data.expiresAt!, revoked_at: null },
          ...prev
        ]);
      }
    } finally {
      setBusy(false);
    }
  }

  async function handleRevokeLink(linkId: string) {
    setError(null);
    setBusy(true);
    try {
      const res = await fetch("/api/share-links", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ linkId, action: "revoke" })
      });
      if (res.ok) {
        setLinks((prev) =>
          prev.map((l) => (l.id === linkId ? { ...l, revoked_at: new Date().toISOString() } : l))
        );
      }
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="grid gap-4 md:grid-cols-2">
      <Card className="space-y-4">
        <div>
          <h2 className="text-base font-semibold text-slate-900">Transfer Ownership</h2>
          <p className="mt-1 text-xs text-slate-600">
            Recipient must accept using their matching FixSpin account email. Upon acceptance,
            your active grants/share links revoke automatically and repair history transfers.
          </p>
        </div>

        {error ? (
          <Alert tone="danger" title="Error">
            {error}
          </Alert>
        ) : null}

        {transferToken ? (
          <Alert tone="success" title="Transfer invitation created">
            <p className="text-xs">
              Share this one-time transfer token with the recipient to accept at{" "}
              <code>/transfers</code>:
            </p>
            <p className="mt-1 break-all font-mono text-xs font-bold">{transferToken}</p>
          </Alert>
        ) : null}

        <form onSubmit={handleTransfer} className="space-y-3">
          <div>
            <Label htmlFor="transfer-email">Recipient email</Label>
            <Input
              id="transfer-email"
              type="email"
              required
              value={toEmail}
              onChange={(e) => setToEmail(e.target.value)}
            />
          </div>
          <div>
            <Label htmlFor="transfer-days">Expires after</Label>
            <Select
              id="transfer-days"
              value={expiryDays}
              onChange={(e) => setExpiryDays(Number(e.target.value))}
            >
              <option value={3}>3 days</option>
              <option value={7}>7 days (default)</option>
              <option value={14}>14 days</option>
            </Select>
          </div>
          <Button type="submit" disabled={busy}>
            Initiate ownership transfer
          </Button>
        </form>
      </Card>

      <Card className="space-y-4">
        <div>
          <h2 className="text-base font-semibold text-slate-900">Scoped Expiring Share Links</h2>
          <p className="mt-1 text-xs text-slate-600">
            Share a masked passport view (never includes personal contact details or plaintext
            IMEI/serial).
          </p>
        </div>

        {createdShareUrl ? (
          <Alert tone="success" title="Share link created">
            <p className="break-all font-mono text-xs">{createdShareUrl}</p>
          </Alert>
        ) : null}

        <div className="space-y-3 border-b border-slate-200 pb-4">
          <div>
            <Label htmlFor="share-hours">Link lifetime</Label>
            <Select
              id="share-hours"
              value={shareHours}
              onChange={(e) => setShareHours(Number(e.target.value))}
            >
              <option value={24}>24 hours</option>
              <option value={72}>72 hours</option>
              <option value={168}>7 days</option>
            </Select>
          </div>

          <label className="flex items-center gap-2 text-sm text-slate-800">
            <input
              type="checkbox"
              checked={includeRepairs}
              onChange={(e) => setIncludeRepairs(e.target.checked)}
              className="h-4 w-4 accent-teal-700"
            />
            Include finalized repair summaries
          </label>

          <Button type="button" onClick={handleCreateShareLink} disabled={busy}>
            Create share link
          </Button>
        </div>

        {links.length === 0 ? (
          <p className="text-xs text-slate-600">No share links created yet.</p>
        ) : (
          <ul className="space-y-2 text-xs">
            {links.map((l) => {
              const expired = new Date(l.expires_at).getTime() <= Date.now();
              return (
                <li
                  key={l.id}
                  className="flex items-center justify-between gap-2 rounded border border-slate-200 px-3 py-2"
                >
                  <div>
                    <p className="font-medium text-slate-800">{l.scope.join(", ")}</p>
                    <p className="text-slate-500">
                      Expires {new Date(l.expires_at).toLocaleString()}
                    </p>
                  </div>
                  {l.revoked_at ? (
                    <Badge tone="danger">Revoked</Badge>
                  ) : expired ? (
                    <Badge tone="neutral">Expired</Badge>
                  ) : (
                    <Button
                      type="button"
                      variant="danger"
                      className="px-2.5 py-1 text-xs"
                      onClick={() => handleRevokeLink(l.id)}
                    >
                      Revoke
                    </Button>
                  )}
                </li>
              );
            })}
          </ul>
        )}
      </Card>
    </div>
  );
}
