import Link from "next/link";
import { redirect } from "next/navigation";
import { isMongoConfigured } from "@/lib/env";
import { getOptionalAuthenticatedActor } from "@/lib/request-context";
import { getActiveUserBusinessIds } from "@/lib/db/permissions";
import { SetupRequiredBanner } from "@/components/setup-required-banner";
import { ShopPortalClient } from "@/components/shop-portal-client";
import { Card } from "@/components/ui/primitives";

export const dynamic = "force-dynamic";

export default async function ShopPortalPage() {
  if (!isMongoConfigured()) {
    return (
      <div className="space-y-6">
        <h1 className="text-2xl font-bold text-slate-900">Technician &amp; Shop Portal</h1>
        <SetupRequiredBanner context="Technician & Shop Portal" />
      </div>
    );
  }

  const { actor, db } = await getOptionalAuthenticatedActor();
  if (!actor || !db) {
    redirect("/login");
  }

  const now = new Date();
  const activeBusinessIds = await getActiveUserBusinessIds(db, actor.id);

  const isShopCapable =
    actor.role === "technician" ||
    actor.role === "shop_admin" ||
    actor.role === "platform_admin" ||
    activeBusinessIds.length > 0;

  if (!isShopCapable) {
    return (
      <div className="space-y-6">
        <h1 className="text-2xl font-bold text-slate-900">Technician &amp; Shop Portal</h1>
        <Card className="space-y-3">
          <p className="text-sm font-medium text-slate-900">
            This portal is only available for repair shop and technician accounts.
          </p>
          <p className="text-sm text-slate-600">
            You are signed in with a personal account. Visit My Devices to manage your registered
            devices and repair history.
          </p>
          <Link
            href="/dashboard"
            className="inline-block rounded-md bg-teal-700 px-4 py-2 text-sm font-semibold text-white hover:bg-teal-800"
          >
            Go to My Devices
          </Link>
        </Card>
      </div>
    );
  }

  const grantOr: Array<Record<string, unknown>> = [
    { granteeType: "user", granteeId: actor.id }
  ];
  if (activeBusinessIds.length > 0) {
    grantOr.push({ granteeType: "business", granteeId: { $in: activeBusinessIds } });
  }

  const grants = await db
    .collection<{
      id: string;
      deviceId: string;
      scope: string[];
      expiresAt: Date;
    }>("access_grants")
    .find({
      revokedAt: null,
      expiresAt: { $gt: now },
      $or: grantOr
    })
    .sort({ createdAt: -1 })
    .limit(25)
    .toArray();

  const devIds = [...new Set(grants.map((g) => g.deviceId))];
  const devs =
    devIds.length > 0
      ? await db
          .collection<{ id: string; category: string; brand: string; model: string }>("devices")
          .find({ id: { $in: devIds } }, { projection: { fixspinId: 0 } })
          .toArray()
      : [];
  const devMap = new Map(devs.map((d) => [d.id, d]));

  const grantedDevices = grants
    .map((g) => {
      const dev = devMap.get(g.deviceId);
      if (!dev) return null;
      return {
        grantId: g.id,
        deviceId: g.deviceId,
        category: dev.category,
        brand: dev.brand,
        model: dev.model,
        scope: g.scope ?? [],
        expiresAt: g.expiresAt.toISOString()
      };
    })
    .filter((item): item is NonNullable<typeof item> => Boolean(item));

  const shopFilter =
    actor.role === "platform_admin"
      ? {}
      : {
          $or: [
            { createdBy: actor.id },
            ...(activeBusinessIds.length ? [{ id: { $in: activeBusinessIds } }] : [])
          ]
        };

  const shops = await db
    .collection<{ id: string; name: string; city: string | null; status: string }>("businesses")
    .find(shopFilter)
    .sort({ createdAt: -1 })
    .limit(20)
    .toArray();

  const adminShopIds = (
    await db
      .collection<{ businessId: string }>("business_members")
      .find({ userId: actor.id, memberRole: "shop_admin", status: "active" })
      .toArray()
  ).map((m) => m.businessId);

  const memberFilter =
    actor.role === "platform_admin"
      ? {}
      : {
          $or: [
            { userId: actor.id },
            ...(adminShopIds.length ? [{ businessId: { $in: adminShopIds } }] : [])
          ]
        };

  const members = await db
    .collection<{
      id: string;
      businessId: string;
      userId: string;
      memberRole: string;
      status: string;
    }>("business_members")
    .find(memberFilter)
    .limit(50)
    .toArray();

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-bold text-slate-900">Technician &amp; Shop Portal</h1>
        <p className="text-sm text-slate-600">
          Open devices with an owner-issued access code or manage your repair shop roster.
        </p>
      </div>
      <ShopPortalClient
        userRole={actor.role}
        grantedDevices={grantedDevices}
        shops={shops.map((s) => ({ id: s.id, name: s.name, city: s.city, status: s.status }))}
        members={members.map((m) => ({
          id: m.id,
          business_id: m.businessId,
          user_id: m.userId,
          member_role: m.memberRole,
          status: m.status
        }))}
      />
    </div>
  );
}
