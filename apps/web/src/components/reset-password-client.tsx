"use client";

import * as React from "react";
import { SetupRequiredBanner } from "@/components/setup-required-banner";
import { HumanCheckCaptcha, type HumanCaptchaState } from "@/components/human-check-captcha";
import { Alert, Button, Card, Input, Label } from "@/components/ui/primitives";

export function ResetPasswordClient({
  dbConfigured,
  isSignedIn
}: {
  dbConfigured: boolean;
  isSignedIn: boolean;
}) {
  const [email, setEmail] = React.useState("");
  const [password, setPassword] = React.useState("");
  const [resetToken, setResetToken] = React.useState<string | null>(null);
  const [captchaState, setCaptchaState] = React.useState<HumanCaptchaState>({
    challengeToken: "",
    answer: ""
  });
  const [captchaResetKey, setCaptchaResetKey] = React.useState(0);
  const [message, setMessage] = React.useState<string | null>(null);
  const [error, setError] = React.useState<string | null>(null);
  const [loading, setLoading] = React.useState(false);

  React.useEffect(() => {
    const t = new URLSearchParams(window.location.search).get("token");
    if (t) setResetToken(t);
  }, []);

  const canCompleteReset = isSignedIn || Boolean(resetToken);

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!dbConfigured) return;
    setError(null);
    setMessage(null);
    setLoading(true);
    try {
      const payload = canCompleteReset
        ? {
            action: "complete",
            ...(resetToken ? { token: resetToken } : {}),
            password
          }
        : {
            action: "request",
            email: email.trim(),
            challengeToken: captchaState.challengeToken,
            answer: captchaState.answer
          };

      const res = await fetch("/api/auth/reset-password", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload)
      });
      const data = (await res.json().catch(() => ({}))) as {
        message?: string;
        updated?: boolean;
        error?: { message?: string };
      };
      setCaptchaResetKey((v) => v + 1);

      if (!res.ok) {
        setError(data.error?.message ?? "Unable to process password reset.");
        return;
      }

      if (canCompleteReset) {
        setPassword("");
        setResetToken(null);
        setMessage("Password updated. You can now sign in with your new password.");
      } else {
        setMessage(
          data.message ??
            "If an account exists for that email, a password reset link is on its way."
        );
      }
    } finally {
      setLoading(false);
    }
  }

  return (
    <div className="mx-auto max-w-md space-y-6">
      <div>
        <h1 className="text-2xl font-bold text-slate-950">
          {canCompleteReset ? "Choose a new password" : "Reset your password"}
        </h1>
        <p className="mt-2 text-sm text-slate-600">
          {canCompleteReset
            ? "Use a strong password with at least 8 characters."
            : "Enter your account email and we’ll send a secure reset link."}
        </p>
      </div>
      {!dbConfigured ? (
        <SetupRequiredBanner context="Password reset" />
      ) : (
        <Card>
          <form onSubmit={handleSubmit} className="space-y-4">
            {error ? <Alert tone="danger">{error}</Alert> : null}
            {message ? <Alert tone="success">{message}</Alert> : null}
            {canCompleteReset ? (
              <div>
                <Label htmlFor="reset-password">New password</Label>
                <Input
                  id="reset-password"
                  type="password"
                  autoComplete="new-password"
                  minLength={8}
                  required
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                />
              </div>
            ) : (
              <>
                <div>
                  <Label htmlFor="reset-email">Email address</Label>
                  <Input
                    id="reset-email"
                    type="email"
                    autoComplete="email"
                    required
                    value={email}
                    onChange={(e) => setEmail(e.target.value)}
                  />
                </div>
                <HumanCheckCaptcha resetKey={captchaResetKey} onChange={setCaptchaState} />
              </>
            )}
            <Button type="submit" disabled={loading} className="w-full">
              {loading
                ? "Please wait..."
                : canCompleteReset
                  ? "Update password"
                  : "Send reset link"}
            </Button>
          </form>
        </Card>
      )}
    </div>
  );
}
