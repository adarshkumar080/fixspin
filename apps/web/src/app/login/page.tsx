"use client";

import * as React from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { getSupabaseBrowserClient } from "@/lib/supabase/client";
import { SetupRequiredBanner } from "@/components/setup-required-banner";
import {
  HumanCheckCaptcha,
  verifyHumanCaptcha,
  type HumanCaptchaState
} from "@/components/human-check-captcha";
import { Alert, Button, Card, Input, Label } from "@/components/ui/primitives";

type LoginMode = "person" | "shop";

export default function LoginPage() {
  const router = useRouter();
  const [mode, setMode] = React.useState<LoginMode>("person");
  const [email, setEmail] = React.useState("");
  const [password, setPassword] = React.useState("");
  const [captchaState, setCaptchaState] = React.useState<HumanCaptchaState>({
    challengeToken: "",
    answer: ""
  });
  const [captchaResetKey, setCaptchaResetKey] = React.useState(0);
  const [nextPath, setNextPath] = React.useState<string | null>(null);
  const [error, setError] = React.useState<string | null>(null);
  const [loading, setLoading] = React.useState(false);

  const supabase = getSupabaseBrowserClient();

  React.useEffect(() => {
    const candidate = new URLSearchParams(window.location.search).get("next");
    if (candidate?.startsWith("/") && !candidate.startsWith("//")) {
      setNextPath(candidate);
    }
  }, []);

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!supabase) return;
    setError(null);
    setLoading(true);
    try {
      const captchaCheck = await verifyHumanCaptcha(captchaState);
      if (!captchaCheck.ok) {
        setError(captchaCheck.message ?? "Verification failed.");
        setCaptchaResetKey((v) => v + 1);
        return;
      }

      const { data, error: signInErr } = await supabase.auth.signInWithPassword({
        email: email.trim(),
        password
      });
      setCaptchaResetKey((value) => value + 1);

      if (signInErr || !data.user) {
        if (signInErr?.message && /failed to fetch/i.test(signInErr.message)) {
          setError(
            "Cannot reach Supabase Auth server. Start local Supabase (npx supabase start) or verify NEXT_PUBLIC_SUPABASE_URL."
          );
        } else {
          setError(signInErr?.message || "Invalid email or password.");
        }
        return;
      }

      const { data: profile, error: profileError } = await supabase
        .from("profiles")
        .select("role")
        .eq("id", data.user.id)
        .maybeSingle();
      if (profileError || !profile) {
        setError("Your FixSpin profile could not be loaded. Please try again.");
        return;
      }

      if (mode === "shop") {
        if (profile.role === "customer" && data.user.user_metadata.account_type === "shop_owner") {
          const response = await fetch("/api/businesses/onboard", { method: "POST" });
          if (!response.ok) {
            setError("We couldn't finish setting up your shop. Please try again.");
            return;
          }
          router.push(nextPath ?? "/shop");
        } else if (profile.role === "shop_admin" || profile.role === "technician") {
          router.push("/shop");
        } else {
          setError("This account doesn't have shop access. Choose Person or create a shop account.");
          return;
        }
      } else {
        router.push(nextPath ?? "/dashboard");
      }
      router.refresh();
    } catch {
      setError("Cannot reach the authentication server. Please try again.");
      setCaptchaResetKey((v) => v + 1);
    } finally {
      setLoading(false);
    }
  }

  return (
    <div className="mx-auto grid max-w-4xl gap-8 md:grid-cols-[1fr_1.1fr] md:items-center">
      <section className="space-y-4">
        <p className="text-sm font-semibold uppercase tracking-[0.18em] text-teal-800">
          Welcome back
        </p>
        <h1 className="text-3xl font-bold tracking-tight text-slate-950">
          Your devices, repairs, and shop in one place.
        </h1>
        <p className="text-slate-600">
          Sign in securely with your email, password, and a quick lightweight verification check.
        </p>
        <div className="flex flex-wrap gap-2 text-sm text-slate-600">
          <span className="rounded-full bg-teal-50 px-3 py-1">Secure sign-in</span>
          <span className="rounded-full bg-teal-50 px-3 py-1">Fast on all devices</span>
        </div>
      </section>

      <Card className="space-y-5 p-6 sm:p-8">
        <div>
          <h2 className="text-xl font-semibold text-slate-900">Sign in to FixSpin</h2>
          <p className="mt-1 text-sm text-slate-600">Choose how you use FixSpin.</p>
        </div>
        <div className="grid grid-cols-2 gap-3" role="group" aria-label="Account type">
          {([
            ["person", "Person", "Manage your devices and repairs"],
            ["shop", "Shop", "Manage a repair shop or team"]
          ] as const).map(([value, title, description]) => (
            <button
              key={value}
              type="button"
              aria-pressed={mode === value}
              onClick={() => setMode(value)}
              className={`rounded-lg border p-3 text-left transition-colors ${
                mode === value
                  ? "border-teal-700 bg-teal-50 ring-1 ring-teal-700"
                  : "border-slate-200 bg-white hover:border-slate-400"
              }`}
            >
              <span className="block font-semibold text-slate-900">{title}</span>
              <span className="mt-1 block text-xs text-slate-600">{description}</span>
            </button>
          ))}
        </div>

        {!supabase ? (
          <SetupRequiredBanner context="Sign in" />
        ) : (
          <>
            <form onSubmit={handleSubmit} className="space-y-4">
              {error ? (
                <Alert tone="danger" title="Sign in failed">
                  {error}
                </Alert>
              ) : null}

              <div>
                <Label htmlFor="login-email">Email address</Label>
                <Input
                  id="login-email"
                  type="email"
                  autoComplete="email"
                  required
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                />
              </div>

              <div>
                <Label htmlFor="login-password">Password</Label>
                <Input
                  id="login-password"
                  type="password"
                  autoComplete="current-password"
                  required
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                />
              </div>

              <HumanCheckCaptcha resetKey={captchaResetKey} onChange={setCaptchaState} />

              <Button type="submit" disabled={loading} className="w-full">
                {loading ? "Signing in..." : `Continue as ${mode === "person" ? "Person" : "Shop"}`}
              </Button>
            </form>

            <p className="text-center text-sm text-slate-600">
              New to FixSpin?{" "}
              <Link
                href={`/signup?type=${mode === "shop" ? "shop" : "person"}`}
                className="font-semibold text-teal-800 underline"
              >
                Create a {mode === "shop" ? "shop" : "personal"} account
              </Link>
            </p>
          </>
        )}
        <Link
          href="/reset-password"
          className="block text-center text-sm font-medium text-teal-800 underline"
        >
          Forgot password?
        </Link>
      </Card>
    </div>
  );
}
