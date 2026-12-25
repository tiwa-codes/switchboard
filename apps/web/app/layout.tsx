import "@fontsource-variable/archivo";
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
        <header className="sticky top-0 z-40 bg-void/90 backdrop-blur">
          <div className="mx-auto flex h-14 max-w-[1560px] items-center gap-4 px-4 sm:gap-8 sm:px-8">
            <Link href="/" className="group flex items-center gap-2.5">
              <Logo />
              <span className="text-lg font-bold tracking-tight">Switchboard</span>
            </Link>
            <NavLinks />
            <a
              href={process.env.NEXT_PUBLIC_REPO_URL ?? "https://github.com"}
              className="ml-auto hidden text-[15px] sm:block font-semibold text-dim hover:text-ink"
            >
              Source
            </a>
          </div>
        </header>
        {isDemo() && (
          <div className="bg-rail px-4 py-2 text-center text-sm text-dim" data-testid="demo-banner">
            Live demo. Everyone shares one floor and you get a desk of your own. The phone line and publishing are off, and the floor
            resets when it goes quiet.{" "}
            <a className="font-semibold text-ink underline underline-offset-2" href={process.env.NEXT_PUBLIC_REPO_URL ?? "https://github.com"}>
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
  // A caller, a cable and a desk.
  return (
    <svg width="30" height="22" viewBox="0 0 30 22" fill="none" aria-hidden>
      <path d="M6 6v3c0 7 18 1 18 9" stroke="currentColor" strokeWidth="3" />
      <circle cx="6" cy="5" r="4.5" fill="var(--color-brand)" />
      <circle cx="24" cy="17" r="4.5" fill="currentColor" />
    </svg>
  );
}
