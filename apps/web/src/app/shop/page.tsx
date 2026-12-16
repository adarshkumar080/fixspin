import { redirect } from "next/navigation";
import { getPublicConfig } from "@/lib/env";
import { getSupabaseServerClient } from "@/lib/supabase/server";
import { SetupRequiredBanner } from "@/components/setup-required-banner";
import { ShopPortalClient } from "@/components/shop-portal-client";

export default async function ShopPortalPage() {
  const cfg = getPublicConfig();
  if (!cfg.configured) {
    return (
      <div className="space-y-6">
        <h1 className="text-2xl font-bold text-slate-900">Technician &amp; Shop Portal</h1>
        <SetupRequiredBanner context="Technician & Shop Portal" />
      </div>
    );
  }

  const supabase = await getSupabaseServerClient();
  const {
    data: { user }
  } = (await supabase?.auth.getUser()) ?? { data: { user: null } };

  if (!user) {
    redirect("/login");
  }

  const { data: profile } = await supabase!
    .from("profiles")
    .select("role")
    .eq("id", user.id)
    .maybeSingle();

  const userRole = (profile?.role as string | undefined) ?? "customer";
  const nowIso = new Date().toISOString();

  const { data: grants } = await supabase!
    .from("access_grants")
    .select(
      "id, device_id, scope, expires_at, devices(fixspin_id, brand, model)"
    )
    .is("revoked_at", null)
    .gt("expires_at", nowIso)
    .order("created_at", { ascending: false })
    .limit(25);

  const grantedDevices = (grants ?? [])
    .filter((g) => g.devices)
    .map((g) => {
      const dev = g.devices as unknown as {
        fixspin_id: string;
        brand: string;
        model: string;
      };
      return {
        grantId: g.id as string,
        deviceId: g.device_id as string,
        fixspinId: dev.fixspin_id,
        brand: dev.brand,
        model: dev.model,
        scope: (g.scope as string[]) ?? [],
        expiresAt: g.expires_at as string
      };
    });

  const { data: shops } = await supabase!
    .from("businesses")
    .select("id, name, city, status")
    .order("created_at", { ascending: false })
    .limit(20);

  const { data: members } = await supabase!
    .from("business_members")
    .select("id, business_id, user_id, member_role, status")
    .limit(50);

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-bold text-slate-900">Technician &amp; Shop Portal</h1>
        <p className="text-sm text-slate-600">
          Open devices with an owner-issued access code or manage your repair shop roster.
        </p>
      </div>
      <ShopPortalClient
        userRole={userRole}
        grantedDevices={grantedDevices}
        shops={(shops ?? []) as Array<{ id: string; name: string; city: string | null; status: string }>}
        members={
          (members ?? []) as Array<{
            id: string;
            business_id: string;
            user_id: string;
            member_role: string;
            status: string;
          }>
        }
      />
    </div>
  );
}
