import { MESSAGES_EN } from "@fixspin/shared";

export function SiteFooter() {
  return (
    <footer className="mt-16 border-t border-slate-200 bg-white">
      <div className="mx-auto max-w-5xl px-4 py-6 text-xs text-slate-600">
        <p className="font-semibold text-slate-800">
          {MESSAGES_EN.brandName} — {MESSAGES_EN.tagline}
        </p>
        <p className="mt-2 leading-relaxed">{MESSAGES_EN.disclaimer}</p>
      </div>
    </footer>
  );
}
