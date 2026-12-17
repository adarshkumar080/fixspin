"use client";

import * as React from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { CATEGORY_LABELS, type DeviceCategory } from "@fixspin/shared";
import { Alert, Badge, Button, Card, Input, Label, Select } from "@/components/ui/primitives";

interface GrantedDeviceRow {
  grantId: string;
  deviceId: string;
  category: string;
  brand: string;
  model: string;
  scope: string[];
  expiresAt: string;
}

interface OtpUnlockedDevice {
  id: string;
  category: string;
  brand: string;
  model: string;
  status: string;
  grantId: string;
}

interface ShopRow {
  id: string;
  name: string;
  city: string | null;
  status: string;
}

interface MemberRow {
  id: string;
  business_id: string;
  user_id: string;
  member_role: string;
  status: string;
}

export function ShopPortalClient({
  userRole,
  grantedDevices,
  shops,
  members
}: {
  userRole: string;
  grantedDevices: GrantedDeviceRow[];
  shops: ShopRow[];
  members: MemberRow[];
}) {
  const router = useRouter();
  const [grantTarget, setGrantTarget] = React.useState<"self" | "business">("self");
  const businessId = shops[0]?.id ?? "";
  const [busy, setBusy] = React.useState(false);

  // Mobile Number -> OTP -> Category Filter lookup state
  const [customerPhone, setCustomerPhone] = React.useState("");
  const [otpChallengeId, setOtpChallengeId] = React.useState<string | null>(null);
  const [otpCode, setOtpCode] = React.useState("");
  const [otpMessage, setOtpMessage] = React.useState<string | null>(null);
  const [otpError, setOtpError] = React.useState<string | null>(null);
  const [otpDevices, setOtpDevices] = React.useState<OtpUnlockedDevice[]>([]);
  const [selectedCategory, setSelectedCategory] = React.useState<string>("all");

  // Shop creation & member invite state
  const [shopName, setShopName] = React.useState("");
  const [shopCity, setShopCity] = React.useState("");
  const [inviteEmail, setInviteEmail] = React.useState("");
  const [inviteRole, setInviteRole] = React.useState<"technician" | "shop_admin">("technician");
  const [shopFeedback, setShopFeedback] = React.useState<string | null>(null);

  const isTechOrAdmin =
    userRole === "technician" || userRole === "shop_admin" || userRole === "platform_admin";
  const isShopAdmin = userRole === "shop_admin" || userRole === "platform_admin";

  async function handleRequestOtp(e: React.FormEvent) {
    e.preventDefault();
    setOtpError(null);
    setOtpMessage(null);
    setOtpDevices([]);
    setSelectedCategory("all");
    setBusy(true);
    try {
      const res = await fetch("/api/shop/mobile-lookup", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "request_otp",
          phone: customerPhone.trim()
        })
      });
      const data = (await res.json()) as {
        challengeId?: string;
        message?: string;
        error?: { message?: string };
      };
      if (!res.ok || !data.challengeId) {
        setOtpError(data.error?.message ?? "Could not send OTP.");
        return;
      }
      setOtpChallengeId(data.challengeId);
      setOtpMessage(data.message ?? "OTP sent to customer notifications.");
    } finally {
      setBusy(false);
    }
  }

  async function handleVerifyOtp(e: React.FormEvent) {
    e.preventDefault();
    if (!otpChallengeId) return;
    setOtpError(null);
    setBusy(true);
    try {
      const res = await fetch("/api/shop/mobile-lookup", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "verify_otp",
          challengeId: otpChallengeId,
          otp: otpCode.trim(),
          grantTarget,
          ...(grantTarget === "business" && businessId ? { businessId } : {})
        })
      });
      const data = (await res.json()) as {
        devices?: OtpUnlockedDevice[];
        error?: { message?: string };
      };
      if (!res.ok) {
        setOtpError(data.error?.message ?? "Invalid or expired OTP.");
        return;
      }
      setOtpDevices(data.devices ?? []);
      setOtpCode("");
      setOtpChallengeId(null);
      setOtpMessage(
        (data.devices?.length ?? 0) > 0
          ? "Verified! Filter by category below to select the device."
          : "OTP verified, but no devices are linked to this mobile number yet."
      );
      router.refresh();
    } finally {
      setBusy(false);
    }
  }

  async function handleCreateShop(e: React.FormEvent) {
    e.preventDefault();
    setShopFeedback(null);
    setBusy(true);
    try {
      const res = await fetch("/api/businesses", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name: shopName, city: shopCity, regionCode: "IN" })
      });
      const data = (await res.json()) as { businessId?: string; error?: { message?: string } };
      if (!res.ok) {
        setShopFeedback(data.error?.message ?? "Failed to create shop.");
        return;
      }
      setShopName("");
      setShopCity("");
      setShopFeedback("Shop created.");
      router.refresh();
    } finally {
      setBusy(false);
    }
  }

  async function handleInviteMember(e: React.FormEvent) {
    e.preventDefault();
    if (!businessId) return;
    setShopFeedback(null);
    setBusy(true);
    try {
      const res = await fetch(`/api/businesses/${encodeURIComponent(businessId)}/members`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          businessId,
          userEmail: inviteEmail.trim(),
          memberRole: inviteRole
        })
      });
      const data = (await res.json()) as { error?: { message?: string } };
      if (!res.ok) {
        setShopFeedback(data.error?.message ?? "Failed to invite member.");
        return;
      }
      setInviteEmail("");
      setShopFeedback("Member invited.");
      router.refresh();
    } finally {
      setBusy(false);
    }
  }

  async function handleMemberStatus(memberId: string, status: "active" | "suspended" | "removed") {
    if (!businessId) return;
    setBusy(true);
    try {
      await fetch(`/api/businesses/${encodeURIComponent(businessId)}/members`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ memberId, status })
      });
      router.refresh();
    } finally {
      setBusy(false);
    }
  }

  const visibleOtpDevices =
    selectedCategory === "all"
      ? otpDevices
      : otpDevices.filter((d) => d.category === selectedCategory);

  const visibleGrantedDevices =
    selectedCategory === "all"
      ? grantedDevices
      : grantedDevices.filter((d) => d.category === selectedCategory);

  return (
    <div className="space-y-6">
      {!isTechOrAdmin ? (
        <Alert tone="info" title="Customer account">
          Customer device lookup is restricted to approved technician or shop admin accounts.
        </Alert>
      ) : (
        <Card className="space-y-4 border-teal-200">
          <div>
            <h2 className="text-base font-semibold text-slate-900">
              Find Customer Devices by Mobile Number (OTP Verified)
            </h2>
            <p className="mt-1 text-xs text-slate-600">
              Enter only the customer&apos;s mobile number. After the customer shares their 6-digit
              OTP, choose the category and select their device (FixSpin ID remains hidden).
            </p>
          </div>

          {otpError ? <Alert tone="danger">{otpError}</Alert> : null}
          {otpMessage ? <Alert tone="success">{otpMessage}</Alert> : null}

          {!otpChallengeId ? (
            <form onSubmit={handleRequestOtp} className="grid gap-4 sm:grid-cols-2">
              <div>
                <Label htmlFor="shop-cust-phone">Customer mobile number</Label>
                <Input
                  id="shop-cust-phone"
                  type="tel"
                  required
                  placeholder="9876543210"
                  value={customerPhone}
                  onChange={(e) => setCustomerPhone(e.target.value)}
                />
              </div>

              {shops.length > 0 ? (
                <div>
                  <Label htmlFor="lookup-target">Access target</Label>
                  <Select
                    id="lookup-target"
                    value={grantTarget}
                    onChange={(e) => setGrantTarget(e.target.value as "self" | "business")}
                  >
                    <option value="self">Only me (this technician)</option>
                    <option value="business">Whole shop team</option>
                  </Select>
                </div>
              ) : null}

              <div className="sm:col-span-2">
                <Button type="submit" disabled={busy}>
                  {busy ? "Sending OTP..." : "Send OTP to Customer"}
                </Button>
              </div>
            </form>
          ) : (
            <form onSubmit={handleVerifyOtp} className="grid gap-4 sm:grid-cols-3">
              <div>
                <Label htmlFor="shop-otp-code">Customer 6-digit OTP</Label>
                <Input
                  id="shop-otp-code"
                  inputMode="numeric"
                  required
                  placeholder="123456"
                  value={otpCode}
                  onChange={(e) => setOtpCode(e.target.value)}
                />
              </div>
              <div className="flex items-end gap-2 sm:col-span-2">
                <Button type="submit" disabled={busy}>
                  {busy ? "Verifying..." : "Verify OTP & Show Devices"}
                </Button>
                <Button
                  type="button"
                  variant="secondary"
                  onClick={() => {
                    setOtpChallengeId(null);
                    setOtpCode("");
                  }}
                >
                  Change number
                </Button>
              </div>
            </form>
          )}

          {otpDevices.length > 0 ? (
            <div className="space-y-3 border-t border-slate-100 pt-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <p className="text-sm font-semibold text-slate-900">
                  Choose Category ({visibleOtpDevices.length} of {otpDevices.length} linked devices)
                </p>
                <Select
                  aria-label="Filter devices by category"
                  value={selectedCategory}
                  onChange={(e) => setSelectedCategory(e.target.value)}
                  className="w-auto"
                >
                  <option value="all">All Categories</option>
                  {Object.entries(CATEGORY_LABELS).map(([k, label]) => (
                    <option key={k} value={k}>
                      {label}
                    </option>
                  ))}
                </Select>
              </div>

              {visibleOtpDevices.length === 0 ? (
                <p className="text-sm text-slate-600">
                  No devices in this category for this customer. Switch category to view others.
                </p>
              ) : (
                <ul className="space-y-2">
                  {visibleOtpDevices.map((d) => (
                    <li
                      key={d.id}
                      className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-slate-200 p-3"
                    >
                      <div>
                        <p className="font-semibold text-slate-900">
                          {d.brand} {d.model}
                        </p>
                        <p className="text-xs text-slate-600">
                          {CATEGORY_LABELS[d.category as DeviceCategory] ?? d.category} •{" "}
                          {d.status}
                        </p>
                      </div>
                      <div className="flex gap-2">
                        <Link
                          href={`/shop/devices/${encodeURIComponent(d.grantId)}`}
                          className="rounded-md border border-slate-300 bg-white px-3 py-1.5 text-xs font-semibold text-slate-900 hover:bg-slate-50"
                        >
                          View Passport
                        </Link>
                        <Link
                          href={`/repairs?deviceId=${encodeURIComponent(d.id)}&grantId=${encodeURIComponent(d.grantId)}`}
                          className="rounded-md bg-teal-700 px-3 py-1.5 text-xs font-semibold text-white hover:bg-teal-800"
                        >
                          Start Repair
                        </Link>
                      </div>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          ) : null}
        </Card>
      )}

      <Card className="space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="text-base font-semibold text-slate-900">Active Customer Devices</h2>
          {grantedDevices.length > 0 ? (
            <Select
              aria-label="Filter active devices by category"
              value={selectedCategory}
              onChange={(e) => setSelectedCategory(e.target.value)}
              className="w-auto text-xs"
            >
              <option value="all">All Categories</option>
              {Object.entries(CATEGORY_LABELS).map(([k, label]) => (
                <option key={k} value={k}>
                  {label}
                </option>
              ))}
            </Select>
          ) : null}
        </div>
        {visibleGrantedDevices.length === 0 ? (
          <p className="text-sm text-slate-600">No active customer device grants.</p>
        ) : (
          <ul className="space-y-2 text-sm">
            {visibleGrantedDevices.map((d) => (
              <li
                key={d.grantId}
                className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-slate-200 px-3 py-2"
              >
                <div>
                  <p className="font-medium text-slate-900">
                    {d.brand} {d.model}
                  </p>
                  <p className="text-xs text-slate-600">
                    {CATEGORY_LABELS[d.category as DeviceCategory] ?? d.category} • Expires{" "}
                    {new Date(d.expiresAt).toLocaleString()}
                  </p>
                </div>
                <div className="flex items-center gap-3">
                  <Link
                    href={`/shop/devices/${encodeURIComponent(d.grantId)}`}
                    className="font-semibold text-teal-800 underline"
                  >
                    Open passport
                  </Link>
                  {d.scope.includes("create_repair") ? (
                    <Link
                      href={`/repairs?deviceId=${encodeURIComponent(d.deviceId)}&grantId=${encodeURIComponent(d.grantId)}`}
                      className="rounded-md bg-teal-700 px-3 py-1.5 text-xs font-semibold text-white hover:bg-teal-800"
                    >
                      Start repair
                    </Link>
                  ) : null}
                </div>
              </li>
            ))}
          </ul>
        )}
      </Card>

      {isShopAdmin ? (
        <Card className="space-y-5">
          <h2 className="text-base font-semibold text-slate-900">Shop Administration</h2>
          {shopFeedback ? <Alert tone="info">{shopFeedback}</Alert> : null}

          <form onSubmit={handleCreateShop} className="grid gap-3 sm:grid-cols-3">
            <div>
              <Label htmlFor="shop-name">New shop name</Label>
              <Input
                id="shop-name"
                required
                placeholder="e.g. Koramangala Fix Lab"
                value={shopName}
                onChange={(e) => setShopName(e.target.value)}
              />
            </div>
            <div>
              <Label htmlFor="shop-city">City</Label>
              <Input
                id="shop-city"
                placeholder="e.g. Bengaluru"
                value={shopCity}
                onChange={(e) => setShopCity(e.target.value)}
              />
            </div>
            <div className="flex items-end">
              <Button type="submit" disabled={busy}>
                Create shop
              </Button>
            </div>
          </form>

          {shops.length > 0 ? (
            <form onSubmit={handleInviteMember} className="grid gap-3 border-t border-slate-100 pt-4 sm:grid-cols-3">
              <div>
                <Label htmlFor="invite-email">Invite member email</Label>
                <Input
                  id="invite-email"
                  type="email"
                  required
                  value={inviteEmail}
                  onChange={(e) => setInviteEmail(e.target.value)}
                />
              </div>
              <div>
                <Label htmlFor="invite-role">Shop role</Label>
                <Select
                  id="invite-role"
                  value={inviteRole}
                  onChange={(e) => setInviteRole(e.target.value as "technician" | "shop_admin")}
                >
                  <option value="technician">Technician</option>
                  <option value="shop_admin">Shop admin</option>
                </Select>
              </div>
              <div className="flex items-end">
                <Button type="submit" disabled={busy}>
                  Invite member
                </Button>
              </div>
            </form>
          ) : null}

          {members.length > 0 ? (
            <div className="space-y-2 border-t border-slate-100 pt-4">
              <p className="text-xs font-semibold uppercase tracking-wide text-slate-500">
                Shop Members
              </p>
              <ul className="space-y-2 text-sm">
                {members.map((m) => (
                  <li
                    key={m.id}
                    className="flex flex-wrap items-center justify-between gap-2 rounded bg-slate-50 px-3 py-2"
                  >
                    <div>
                      <span className="font-mono text-xs">{m.user_id}</span>{" "}
                      <Badge tone="neutral">{m.member_role}</Badge>{" "}
                      <Badge tone={m.status === "active" ? "success" : "warning"}>{m.status}</Badge>
                    </div>
                    <div className="flex gap-2">
                      {m.status !== "active" ? (
                        <Button
                          type="button"
                          variant="secondary"
                          className="px-2 py-1 text-xs"
                          onClick={() => void handleMemberStatus(m.id, "active")}
                        >
                          Approve
                        </Button>
                      ) : null}
                      {m.status === "active" ? (
                        <Button
                          type="button"
                          variant="secondary"
                          className="px-2 py-1 text-xs"
                          onClick={() => void handleMemberStatus(m.id, "suspended")}
                        >
                          Suspend
                        </Button>
                      ) : null}
                    </div>
                  </li>
                ))}
              </ul>
            </div>
          ) : null}
        </Card>
      ) : null}
    </div>
  );
}
