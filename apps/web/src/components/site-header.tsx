import Link from "next/link";
import { MESSAGES_EN } from "@fixspin/shared";

export function SiteHeader({
  userEmail,
  userRole
}: {
  userEmail?: string | null;
  userRole?: string | null;
}) {
  return (
    <header className="border-b border-slate-200 bg-white">
      <div className="mx-auto flex max-w-5xl flex-wrap items-center justify-between gap-3 px-4 py-3">
        <Link href="/" className="flex items-center gap-2 font-bold text-slate-900">
          <span className="inline-flex h-8 w-8 items-center justify-center rounded-md bg-teal-700 text-sm text-white">
            FS
          </span>
          <span>{MESSAGES_EN.brandName}</span>
        </Link>

        <nav aria-label="Main navigation" className="flex flex-wrap items-center gap-4 text-sm font-medium">
          {userEmail ? (
            <>
              <Link href="/dashboard" className="text-slate-700 hover:text-teal-800">
                Dashboard
              </Link>
              <Link href="/devices" className="text-slate-700 hover:text-teal-800">
                My Devices
              </Link>
              <Link href="/repairs" className="text-slate-700 hover:text-teal-800">
                Repairs
              </Link>
              <Link href="/transfers" className="text-slate-700 hover:text-teal-800">
                Transfers
              </Link>
              <Link href="/shop" className="text-slate-700 hover:text-teal-800">
                Technician / Shop
              </Link>
              <Link href="/scan" className="text-slate-700 hover:text-teal-800">
                Scanner
              </Link>
              <Link href="/settings/privacy" className="text-slate-700 hover:text-teal-800">
                Privacy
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
  );
}
