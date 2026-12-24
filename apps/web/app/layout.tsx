import "@fontsource-variable/space-grotesk";
import "@fontsource/jetbrains-mono/400.css";
import "@fontsource/jetbrains-mono/600.css";
import "./globals.css";
import type { Metadata } from "next";
import Link from "next/link";
import { NavLinks } from "@/components/nav-links";
import { isDemo } from "@/lib/server/demo";

export const metadata: Metadata = {
  title: "Switchboard: an open-source call centre kit",
  description:
    "Design IVR call flows on a canvas, test them with a simulated phone, and watch a Postgres-backed queue route calls to agents live.",
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en">
      <body className="min-h-dvh">
        <header className="sticky top-0 z-40 border-b border-rail bg-void/80 backdrop-blur">
          <div className="mx-auto flex h-12 max-w-[1600px] items-center gap-6 px-4">
            <Link href="/" className="group flex items-center gap-2.5">
              <Logo />
              <span className="font-mono text-[13px] font-semibold tracking-[0.28em]">SWITCHBOARD</span>
            </Link>
            <NavLinks />
            <a
              href={process.env.NEXT_PUBLIC_REPO_URL ?? "https://github.com"}
              className="ml-auto font-mono text-[11px] uppercase tracking-widest text-dim hover:text-signal"
            >
              Source
            </a>
          </div>
        </header>
        {isDemo() && (
          <div className="border-b border-rail bg-signal/10 px-4 py-1.5 text-center font-mono text-[11px] text-dim" data-testid="demo-banner">
            Live demo. Everyone shares one floor and you get a desk of your own. The phone line and publishing are off, and the floor
            resets when it goes quiet.{" "}
            <a className="text-signal hover:underline" href={process.env.NEXT_PUBLIC_REPO_URL ?? "https://github.com"}>
              Run the full version yourself
            </a>
          </div>
        )}
        {children}
      </body>
    </html>
  );
}

function Logo() {
  // Three jacks and a patch cable.
  return (
    <svg width="22" height="22" viewBox="0 0 22 22" aria-hidden>
      <circle cx="4" cy="5" r="2.5" fill="none" stroke="var(--color-dim)" strokeWidth="1.5" />
      <circle cx="18" cy="5" r="2.5" fill="none" stroke="var(--color-dim)" strokeWidth="1.5" />
      <circle cx="11" cy="17" r="2.5" fill="var(--color-signal)" />
      <path d="M4 7.5 C4 14, 11 10, 11 14.5" fill="none" stroke="var(--color-signal)" strokeWidth="1.5" />
      <path d="M18 7.5 C18 12, 14 13, 12.5 15" fill="none" stroke="var(--color-ring)" strokeWidth="1.5" opacity=".8" />
    </svg>
  );
}
