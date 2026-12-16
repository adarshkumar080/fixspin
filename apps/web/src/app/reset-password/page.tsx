"use client";

import * as React from "react";
import { getSupabaseBrowserClient } from "@/lib/supabase/client";
import { getPublicConfig } from "@/lib/env";
import { SetupRequiredBanner } from "@/components/setup-required-banner";
import { TurnstileWidget } from "@/components/turnstile-widget";
import { Alert, Button, Card, Input, Label } from "@/components/ui/primitives";

export default function ResetPasswordPage() {
  const [email, setEmail] = React.useState("");
  const [password, setPassword] = React.useState("");
  const [hasRecoverySession, setHasRecoverySession] = React.useState(false);
  const [captchaToken, setCaptchaToken] = React.useState<string | null>(null);
  const [captchaResetKey, setCaptchaResetKey] = React.useState(0);
  const [message, setMessage] = React.useState<string | null>(null);
  const [error, setError] = React.useState<string | null>(null);
  const [loading, setLoading] = React.useState(false);

  const supabase = getSupabaseBrowserClient();
  const cfg = getPublicConfig();

  React.useEffect(() => {
    if (!supabase) return;
    void supabase.auth.getSession().then(({ data }) => {
      setHasRecoverySession(Boolean(data.session));
    });
    const { data } = supabase.auth.onAuthStateChange((_event, session) => {
      setHasRecoverySession(Boolean(session));
    });
    return () => data.subscription.unsubscribe();
  }, [supabase]);

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!supabase) return;
    setError(null);
    setMessage(null);

    if (!hasRecoverySession && (!cfg.turnstileSiteKey || !captchaToken)) {
      setError("Complete the CAPTCHA verification before requesting a reset link.");
      return;
    }

    setLoading(true);
    try {
      if (hasRecoverySession) {
        const { error: updateError } = await supabase.auth.updateUser({ password });
        if (updateError) {
          setError("We couldn't update your password. Request a new reset link and try again.");
          return;
        }
        await supabase.auth.signOut();
        setHasRecoverySession(false);
        setPassword("");
        setMessage("Password updated. You can now sign in with your new password.");
      } else {
        const { error: resetError } = await supabase.auth.resetPasswordForEmail(email.trim(), {
          ...(captchaToken ? { captchaToken } : {}),
          redirectTo: `${window.location.origin}/reset-password`
        });
        setCaptchaToken(null);
        setCaptchaResetKey((value) => value + 1);
        if (resetError) {
          setError("We couldn't send a reset link. Check your email and try again.");
          return;
        }
        setMessage("If an account exists for that email, a password reset link is on its way.");
      }
    } finally {
      setLoading(false);
    }
  }

  return (
    <div className="mx-auto max-w-md space-y-6">
      <div>
        <h1 className="text-2xl font-bold text-slate-950">
          {hasRecoverySession ? "Choose a new password" : "Reset your password"}
        </h1>
        <p className="mt-2 text-sm text-slate-600">
          {hasRecoverySession
            ? "Use a strong password with at least 8 characters."
            : "Enter your account email and we’ll send a secure reset link."}
        </p>
      </div>
      {!supabase ? (
        <SetupRequiredBanner context="Password reset" />
      ) : (
        <Card>
          <form onSubmit={handleSubmit} className="space-y-4">
            {error ? <Alert tone="danger">{error}</Alert> : null}
            {message ? <Alert tone="success">{message}</Alert> : null}
            {hasRecoverySession ? (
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
                <TurnstileWidget onToken={setCaptchaToken} resetKey={captchaResetKey} />
              </>
            )}
            <Button
              type="submit"
              disabled={loading || (!hasRecoverySession && !cfg.turnstileSiteKey)}
              className="w-full"
            >
              {loading
                ? "Please wait..."
                : hasRecoverySession
                  ? "Update password"
                  : "Send reset link"}
            </Button>
          </form>
        </Card>
      )}
    </div>
  );
}
