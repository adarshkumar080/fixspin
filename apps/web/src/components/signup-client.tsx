"use client";

import * as React from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { SetupRequiredBanner } from "@/components/setup-required-banner";
import { HumanCheckCaptcha, type HumanCaptchaState } from "@/components/human-check-captcha";
import { Alert, Button, Card, Input, Label } from "@/components/ui/primitives";

type AccountType = "person" | "shop";

export function SignupClient({ dbConfigured }: { dbConfigured: boolean }) {
  const router = useRouter();
  const [accountType, setAccountType] = React.useState<AccountType>("person");
  const [displayName, setDisplayName] = React.useState("");
  const [shopName, setShopName] = React.useState("");
  const [shopCity, setShopCity] = React.useState("");
  const [phone, setPhone] = React.useState("");
  const [email, setEmail] = React.useState("");
  const [password, setPassword] = React.useState("");
  const [captchaState, setCaptchaState] = React.useState<HumanCaptchaState>({
    challengeToken: "",
    answer: ""
  });
  const [captchaResetKey, setCaptchaResetKey] = React.useState(0);
  const [error, setError] = React.useState<string | null>(null);
  const [loading, setLoading] = React.useState(false);

  React.useEffect(() => {
    setAccountType(
      new URLSearchParams(window.location.search).get("type") === "shop" ? "shop" : "person"
    );
  }, []);

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!dbConfigured) return;
    setError(null);
    setLoading(true);

    try {
      const res = await fetch("/api/auth/signup", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          displayName: displayName.trim(),
          phone: phone.trim(),
          email: email.trim(),
          password,
          accountType,
          ...(accountType === "shop"
            ? { shopName: shopName.trim(), shopCity: shopCity.trim() || undefined }
            : {}),
          challengeToken: captchaState.challengeToken,
          answer: captchaState.answer
        })
      });
      const data = (await res.json().catch(() => ({}))) as {
        redirectTo?: string;
        error?: { message?: string };
      };
      setCaptchaResetKey((v) => v + 1);

      if (!res.ok) {
        setError(data.error?.message ?? "We couldn't create your account. Check your details and try again.");
        return;
      }

      router.push(data.redirectTo ?? "/dashboard");
      router.refresh();
    } catch {
      setError("Network error while creating your account. Please try again.");
      setCaptchaResetKey((v) => v + 1);
    } finally {
      setLoading(false);
    }
  }

  return (
    <div className="mx-auto max-w-xl space-y-6">
      <div>
        <p className="text-sm font-semibold uppercase tracking-[0.18em] text-teal-800">
          Get started
        </p>
        <h1 className="mt-2 text-3xl font-bold tracking-tight text-slate-950">
          Create your FixSpin account
        </h1>
        <p className="mt-2 text-slate-600">One account email and password for secure access.</p>
      </div>

      <Card className="p-6 sm:p-8">
        <div className="mb-5 grid grid-cols-2 gap-3" role="group" aria-label="Account type">
          {([
            ["person", "Person", "For personal devices"],
            ["shop", "Shop", "For repair businesses"]
          ] as const).map(([value, title, description]) => (
            <button
              key={value}
              type="button"
              aria-pressed={accountType === value}
              onClick={() => setAccountType(value)}
              className={`rounded-lg border p-3 text-left ${
                accountType === value
                  ? "border-teal-700 bg-teal-50 ring-1 ring-teal-700"
                  : "border-slate-200 bg-white hover:border-slate-400"
              }`}
            >
              <span className="block font-semibold text-slate-900">{title}</span>
              <span className="mt-1 block text-xs text-slate-600">{description}</span>
            </button>
          ))}
        </div>

        {!dbConfigured ? (
          <SetupRequiredBanner context="Account registration" />
        ) : (
          <form onSubmit={handleSubmit} className="space-y-4">
            {error ? (
              <Alert tone="danger" title="Could not create account">
                {error}
              </Alert>
            ) : null}

            <div>
              <Label htmlFor="signup-name">Your name</Label>
              <Input
                id="signup-name"
                type="text"
                autoComplete="name"
                required
                minLength={2}
                maxLength={80}
                value={displayName}
                onChange={(e) => setDisplayName(e.target.value)}
              />
            </div>

            {accountType === "shop" ? (
              <>
                <div>
                  <Label htmlFor="signup-shop-name">Shop name</Label>
                  <Input
                    id="signup-shop-name"
                    type="text"
                    required
                    minLength={2}
                    maxLength={120}
                    value={shopName}
                    onChange={(e) => setShopName(e.target.value)}
                  />
                </div>
                <div>
                  <Label htmlFor="signup-shop-city">City (optional)</Label>
                  <Input
                    id="signup-shop-city"
                    type="text"
                    maxLength={120}
                    value={shopCity}
                    onChange={(e) => setShopCity(e.target.value)}
                  />
                </div>
              </>
            ) : null}

            <div>
              <Label htmlFor="signup-phone">Mobile number (linked to your devices)</Label>
              <Input
                id="signup-phone"
                type="tel"
                autoComplete="tel"
                placeholder="9876543210"
                required
                minLength={10}
                maxLength={20}
                value={phone}
                onChange={(e) => setPhone(e.target.value)}
              />
            </div>

            <div>
              <Label htmlFor="signup-email">Email address</Label>
              <Input
                id="signup-email"
                type="email"
                autoComplete="email"
                required
                value={email}
                onChange={(e) => setEmail(e.target.value)}
              />
            </div>

            <div>
              <Label htmlFor="signup-password">Password (minimum 8 characters)</Label>
              <Input
                id="signup-password"
                type="password"
                autoComplete="new-password"
                required
                minLength={8}
                value={password}
                onChange={(e) => setPassword(e.target.value)}
              />
            </div>

            <HumanCheckCaptcha resetKey={captchaResetKey} onChange={setCaptchaState} />

            <Button type="submit" disabled={loading} className="w-full">
              {loading ? "Creating account..." : `Create ${accountType} account`}
            </Button>
          </form>
        )}
      </Card>

      <p className="text-sm text-slate-600">
        Already registered?{" "}
        <Link href="/login" className="font-semibold text-teal-800 underline">
          Sign in
        </Link>
      </p>
    </div>
  );
}
