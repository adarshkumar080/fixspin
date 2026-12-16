"use client";

import * as React from "react";
import type { AccessScope } from "@fixspin/shared";
import { Alert, Badge, Button, Card, Label, Select } from "@/components/ui/primitives";

interface GrantItem {
  id: string;
  grantee_type: string;
  grantee_id: string;
  scope: string[];
  expires_at: string;
  revoked_at: string | null;
  created_at: string;
}

export function DeviceAccessPanel({
  deviceId,
  initialGrants
}: {
  deviceId: string;
  initialGrants: GrantItem[];
}) {
  const [grants, setGrants] = React.useState<GrantItem[]>(initialGrants);
  const [expiresInMinutes, setExpiresInMinutes] = React.useState(30);
  const [allowCreateRepair, setAllowCreateRepair] = React.useState(true);
  const [issuedCode, setIssuedCode] = React.useState<{
    code: string;
    expiresAt: string;
  } | null>(null);
  const [error, setError] = React.useState<string | null>(null);
  const [busy, setBusy] = React.useState(false);

  async function handleIssueCode() {
    setError(null);
    setBusy(true);
    try {
      const scope: AccessScope[] = ["view_passport", "view_repairs"];
      if (allowCreateRepair) scope.push("create_repair");

      const res = await fetch("/api/access-codes", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ deviceId, scope, expiresInMinutes })
      });
      const data = (await res.json()) as {
        code?: string;
        expiresAt?: string;
        error?: { message?: string };
      };
      if (!res.ok || !data.code) {
        setError(data.error?.message ?? "Failed to generate access code.");
        return;
      }
      setIssuedCode({ code: data.code, expiresAt: data.expiresAt ?? "" });
    } finally {
      setBusy(false);
    }
  }

  async function handleRevoke(grantId: string) {
    setError(null);
    setBusy(true);
    try {
      const res = await fetch("/api/access-grants", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ grantId, action: "revoke" })
      });
      const data = (await res.json()) as { revokedAt?: string; error?: { message?: string } };
      if (!res.ok) {
        setError(data.error?.message ?? "Failed to revoke grant.");
        return;
      }
      setGrants((prev) =>
        prev.map((g) =>
          g.id === grantId ? { ...g, revoked_at: data.revokedAt ?? new Date().toISOString() } : g
        )
      );
    } finally {
      setBusy(false);
    }
  }

  return (
    <Card className="space-y-4">
      <div>
        <h2 className="text-base font-semibold text-slate-900">
          Technician &amp; Shop Access Control
        </h2>
        <p className="mt-1 text-xs text-slate-600">
          Generate a short-lived one-time access code to let a technician or shop open this
          device. Grants expire automatically and can be revoked immediately.
        </p>
      </div>

      {error ? (
        <Alert tone="danger" title="Access control error">
          {error}
        </Alert>
      ) : null}

      {issuedCode ? (
        <Alert tone="success" title="One-time access code generated">
          <p className="mt-1">
            Share your FixSpin ID and this code with your technician:{" "}
            <strong className="font-mono text-base tracking-wider">{issuedCode.code}</strong>
          </p>
          <p className="mt-1 text-xs">
            This code is shown once and expires at{" "}
            {new Date(issuedCode.expiresAt).toLocaleString()}.
          </p>
        </Alert>
      ) : null}

      <div className="flex flex-wrap items-end gap-4 border-b border-slate-200 pb-4">
        <div>
          <Label htmlFor="code-expiry">Code validity</Label>
          <Select
            id="code-expiry"
            value={expiresInMinutes}
            onChange={(e) => setExpiresInMinutes(Number(e.target.value))}
          >
            <option value={15}>15 minutes</option>
            <option value={30}>30 minutes</option>
            <option value={60}>1 hour</option>
            <option value={240}>4 hours</option>
          </Select>
        </div>

        <label className="flex items-center gap-2 text-sm text-slate-800">
          <input
            type="checkbox"
            checked={allowCreateRepair}
            onChange={(e) => setAllowCreateRepair(e.target.checked)}
            className="h-4 w-4 accent-teal-700"
          />
          Allow creating a repair job
        </label>

        <Button type="button" onClick={handleIssueCode} disabled={busy}>
          {busy ? "Working..." : "Generate access code"}
        </Button>
      </div>

      <div>
        <h3 className="text-sm font-semibold text-slate-800">Issued Access Grants</h3>
        {grants.length === 0 ? (
          <p className="mt-2 text-sm text-slate-600">No technician or shop grants issued yet.</p>
        ) : (
          <ul className="mt-2 space-y-2 text-sm">
            {grants.map((g) => {
              const isExpired = new Date(g.expires_at).getTime() <= Date.now();
              return (
                <li
                  key={g.id}
                  className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-slate-200 px-3 py-2"
                >
                  <div>
                    <p className="font-medium text-slate-900">
                      {g.grantee_type === "business" ? "Shop grant" : "Technician grant"}{" "}
                      <span className="font-mono text-xs text-slate-500">
                        ({g.grantee_id.slice(0, 8)}…)
                      </span>
                    </p>
                    <p className="text-xs text-slate-600">
                      Scopes: {g.scope.join(", ")} • Expires{" "}
                      {new Date(g.expires_at).toLocaleString()}
                    </p>
                  </div>
                  <div className="flex items-center gap-2">
                    {g.revoked_at ? (
                      <Badge tone="danger">Revoked</Badge>
                    ) : isExpired ? (
                      <Badge tone="neutral">Expired</Badge>
                    ) : (
                      <>
                        <Badge tone="success">Active</Badge>
                        <Button
                          type="button"
                          variant="danger"
                          onClick={() => handleRevoke(g.id)}
                          disabled={busy}
                          className="px-3 py-1 text-xs"
                        >
                          Revoke now
                        </Button>
                      </>
                    )}
                  </div>
                </li>
              );
            })}
          </ul>
        )}
      </div>
    </Card>
  );
}
