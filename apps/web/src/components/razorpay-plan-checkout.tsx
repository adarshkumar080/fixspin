"use client";

import * as React from "react";
import Link from "next/link";
import Script from "next/script";
import { getPublicConfig } from "@/lib/env";
import { Alert, Button, Select } from "@/components/ui/primitives";

declare global {
  interface Window {
    Razorpay?: new (options: {
      key: string;
      subscription_id: string;
      name: string;
      description: string;
      theme: { color: string };
      handler: () => void;
      modal: { ondismiss: () => void };
    }) => { open: () => void };
  }
}

export function RazorpayPlanCheckout({
  planCode,
  planName,
  businesses = [],
  businessesLoadFailed = false
}: {
  planCode: "technician_pro" | "repair_business";
  planName: string;
  businesses?: Array<{ id: string; name: string }>;
  businessesLoadFailed?: boolean;
}) {
  const [scriptLoaded, setScriptLoaded] = React.useState(false);
  const [loading, setLoading] = React.useState(false);
  const [message, setMessage] = React.useState<string | null>(null);
  const [error, setError] = React.useState<string | null>(null);
  const cfg = getPublicConfig();
  const [businessId, setBusinessId] = React.useState(businesses[0]?.id ?? "");

  async function startCheckout() {
    setError(null);
    setMessage(null);
    setLoading(true);
    try {
      const response = await fetch("/api/payments/subscriptions", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          planCode,
          ...(planCode === "repair_business" ? { businessId } : {})
        })
      });
      const result = (await response.json().catch(() => null)) as
        | { subscriptionId?: string; keyId?: string; error?: { message?: string } }
        | null;
      if (!response.ok || !result?.subscriptionId || !result.keyId) {
        setError(result?.error?.message ?? "Unable to start checkout. Please try again.");
        return;
      }
      if (!window.Razorpay) {
        setError("Razorpay Checkout did not load. Check your connection and try again.");
        return;
      }

      const checkout = new window.Razorpay({
        key: result.keyId,
        subscription_id: result.subscriptionId,
        name: "FixSpin",
        description: `${planName} subscription`,
        theme: { color: "#0f766e" },
        handler: () => {
          setMessage("Payment submitted. Your plan will activate after Razorpay confirms it.");
        },
        modal: {
          ondismiss: () => {
            setMessage("Checkout closed. You can try again whenever you're ready.");
          }
        }
      });
      checkout.open();
    } finally {
      setLoading(false);
    }
  }

  if (!cfg.razorpayKeyId) {
    return <p className="text-sm text-amber-900">Razorpay setup required to purchase.</p>;
  }
  if (planCode === "repair_business" && businessesLoadFailed) {
    return <Alert tone="danger">Unable to load your shops. Refresh the page and try again.</Alert>;
  }
  if (planCode === "repair_business" && businesses.length === 0) {
    return (
      <p className="text-sm text-slate-600">
        <Link href="/shop" className="font-semibold text-teal-800 underline">
          Create or join a shop
        </Link>{" "}
        before subscribing.
      </p>
    );
  }

  return (
    <div className="space-y-3">
      <Script
        src="https://checkout.razorpay.com/v1/checkout.js"
        strategy="afterInteractive"
        onReady={() => setScriptLoaded(true)}
      />
      {error ? <Alert tone="danger">{error}</Alert> : null}
      {message ? <Alert tone="success">{message}</Alert> : null}
      {planCode === "repair_business" ? (
        <div>
          <label htmlFor="razorpay-business" className="block text-sm font-medium text-slate-800">
            Shop
          </label>
          <Select
            id="razorpay-business"
            value={businessId}
            onChange={(event) => setBusinessId(event.target.value)}
          >
            {businesses.map((business) => (
              <option key={business.id} value={business.id}>
                {business.name}
              </option>
            ))}
          </Select>
        </div>
      ) : null}
      <Button
        type="button"
        className="w-full"
        disabled={!scriptLoaded || loading || (planCode === "repair_business" && !businessId)}
        onClick={() => void startCheckout()}
      >
        {loading ? "Preparing checkout..." : `Pay with Razorpay`}
      </Button>
    </div>
  );
}
