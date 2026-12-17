import Link from "next/link";
import { MESSAGES_EN } from "@fixspin/shared";
import { History, QrCode, Settings, Smartphone, Wrench } from "lucide-react";

export function SiteHeader({
  userEmail,
  userRole
}: {
  userEmail?: string | null;
  userRole?: string | null;
}) {
  const isShopUser =
    userRole === "technician" || userRole === "shop_admin" || userRole === "platform_admin";

  return (
    <>
      <header className="border-b border-slate-200 bg-white">
        <div className="mx-auto flex max-w-5xl flex-wrap items-center justify-between gap-3 px-4 py-3">
          <Link
            href={userEmail ? "/dashboard" : "/"}
            className="flex items-center gap-2 font-bold text-slate-900"
          >
            <span className="inline-flex h-8 w-8 items-center justify-center rounded-md bg-teal-700 text-sm text-white">
              FS
            </span>
            <span>{MESSAGES_EN.brandName}</span>
          </Link>

          <nav
            aria-label="Main navigation"
            className="flex flex-wrap items-center gap-4 text-sm font-medium"
          >
            {userEmail ? (
              <>
                <Link href="/dashboard" className="text-slate-700 hover:text-teal-800">
                  {isShopUser ? "Dashboard" : "My Devices"}
                </Link>
                <Link href="/repairs" className="text-slate-700 hover:text-teal-800">
                  {isShopUser ? "Repair Workspace" : "Repair History"}
                </Link>
                {isShopUser ? (
                  <Link href="/shop" className="text-slate-700 hover:text-teal-800">
                    Technician / Shop
                  </Link>
                ) : null}
                <Link href="/scan" className="text-slate-700 hover:text-teal-800">
                  Scanner
                </Link>
                <Link href="/settings/account" className="text-slate-700 hover:text-teal-800">
                  Account
                </Link>
                {userRole === "platform_admin" ? (
                  <Link href="/admin" className="text-slate-700 hover:text-teal-800">
                    Admin Queue
                  </Link>
                ) : null}
                <form action="/auth/signout" method="post">
                  <button
                    type="submit"
                    className="rounded-md border border-slate-300 px-3 py-1.5 text-xs font-semibold text-slate-800 hover:bg-slate-50"
                  >
                    Sign out
                  </button>
                </form>
              </>
            ) : (
              <>
                <Link href="/login" className="text-slate-700 hover:text-teal-800">
                  Sign in
                </Link>
                <Link
                  href="/signup"
                  className="rounded-md bg-teal-700 px-3 py-1.5 text-white hover:bg-teal-800"
                >
                  Create account
                </Link>
              </>
            )}
          </nav>
        </div>
      </header>

      {userEmail ? (
        <nav
          aria-label="Mobile quick navigation"
          className="fixed right-0 bottom-0 left-0 z-40 border-t border-slate-200 bg-white/95 backdrop-blur md:hidden"
        >
          <div className="mx-auto grid max-w-md grid-cols-4 px-2 py-2 text-center text-[11px] font-semibold text-slate-700">
            <Link
              href="/dashboard"
              className="flex flex-col items-center gap-1 rounded-md py-1 hover:text-teal-800"
            >
              <Smartphone className="h-4 w-4 text-teal-700" aria-hidden="true" />
              <span>{isShopUser ? "Home" : "Devices"}</span>
            </Link>
            <Link
              href="/scan"
              className="flex flex-col items-center gap-1 rounded-md py-1 hover:text-teal-800"
            >
              <QrCode className="h-4 w-4 text-teal-700" aria-hidden="true" />
              <span>Scan QR</span>
            </Link>
            {isShopUser ? (
              <Link
                href="/shop"
                className="flex flex-col items-center gap-1 rounded-md py-1 hover:text-teal-800"
              >
                <Wrench className="h-4 w-4 text-teal-700" aria-hidden="true" />
                <span>Shop</span>
              </Link>
            ) : (
              <Link
                href="/repairs"
                className="flex flex-col items-center gap-1 rounded-md py-1 hover:text-teal-800"
              >
                <History className="h-4 w-4 text-teal-700" aria-hidden="true" />
                <span>Repairs</span>
              </Link>
            )}
            <Link
              href="/settings/account"
              className="flex flex-col items-center gap-1 rounded-md py-1 hover:text-teal-800"
            >
              <Settings className="h-4 w-4 text-teal-700" aria-hidden="true" />
              <span>Account</span>
            </Link>
          </div>
        </nav>
      ) : null}
    </>
  );
}
