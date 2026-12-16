import Link from "next/link";
import { Alert, Badge, Card } from "@/components/ui/primitives";
import { RazorpayPlanCheckout } from "@/components/razorpay-plan-checkout";
import { getPublicConfig, getServerSecrets } from "@/lib/env";
import { getSupabaseServerClient } from "@/lib/supabase/server";

const PLANS = [
  {
    code: "customer_free",
    name: "Customer Basic",
    price: "Free",
    summary: "Manual device registration, masked identifiers, repair approvals, and transfers."
  },
  {
    code: "technician_pro",
    name: "Technician Pro",
    price: "₹249 / month",
    summary: "Technician lookup workflows, estimates, finalized repair logs, and amendments."
  },
  {
    code: "repair_business",
    name: "Repair Business",
    price: "₹699 / month",
    summary: "Shop roster management, business-scoped grants, and team repair assignment."
  }
] as const;

export default async function PricingPage() {
  const supabase = await getSupabaseServerClient();
  const {
    data: { user }
  } = supabase ? await supabase.auth.getUser() : { data: { user: null } };
  let businesses: Array<{ id: string; name: string }> = [];
  let businessesLoadFailed = false;
  if (user && supabase) {
    const { data: memberships, error: membershipError } = await supabase
      .from("business_members")
      .select("business_id")
      .eq("user_id", user.id)
      .eq("member_role", "shop_admin")
      .eq("status", "active");
    if (membershipError) {
      console.error("[FixSpin] Unable to load billing shop memberships.");
      businessesLoadFailed = true;
    } else if (memberships?.length) {
      const { data: rows, error: businessError } = await supabase
        .from("businesses")
        .select("id, name")
        .in(
          "id",
          memberships.map((membership) => membership.business_id)
        );
      if (businessError) {
        console.error("[FixSpin] Unable to load billing shop names.");
        businessesLoadFailed = true;
      } else {
        businesses = rows ?? [];
      }
    }
  }
  const cfg = getPublicConfig();
  const secrets = getServerSecrets();
  const paymentConfigured = Boolean(
    cfg.razorpayKeyId &&
      secrets.razorpayKeySecret &&
      secrets.razorpayWebhookSecret &&
      secrets.razorpayTechnicianPlanId &&
      secrets.razorpayBusinessPlanId
  );

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-bold text-slate-900">FixSpin Plans</h1>
        <p className="text-sm text-slate-600">
          Secure monthly subscriptions for technicians and repair shops, powered by Razorpay.
        </p>
      </div>

      {!paymentConfigured ? (
        <Alert tone="warning" title="Razorpay setup required">
          Add the Razorpay key, secret, webhook secret, and monthly plan IDs to enable live
          subscriptions. Configure the webhook URL shown in the setup documentation.
        </Alert>
      ) : (
        <Alert tone="info" title="Payment confirmation">
          Plans activate only after FixSpin receives a valid signed confirmation from Razorpay.
        </Alert>
      )}

      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
        {PLANS.map((plan) => (
          <Card key={plan.code} className="flex flex-col justify-between gap-5">
            <div>
              <h2 className="text-base font-semibold text-slate-900">{plan.name}</h2>
              <p className="mt-1 text-xl font-bold text-teal-900">{plan.price}</p>
              <p className="mt-2 text-sm text-slate-600">{plan.summary}</p>
            </div>
            <div className="space-y-3">
              {plan.code === "customer_free" ? (
                <Badge tone="success">Free plan</Badge>
              ) : !user ? (
                <Link
                  href="/login"
                  className="inline-flex w-full items-center justify-center rounded-md bg-teal-700 px-4 py-2 text-sm font-semibold text-white hover:bg-teal-800"
                >
                  Sign in to subscribe
                </Link>
              ) : (
                <RazorpayPlanCheckout
                  planCode={plan.code}
                  planName={plan.name}
                  businesses={businesses}
                  businessesLoadFailed={businessesLoadFailed}
                />
              )}
            </div>
          </Card>
        ))}
      </div>
    </div>
  );
}
