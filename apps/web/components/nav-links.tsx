"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";

const LINKS = [
  { href: "/builder", label: "IVR builder" },
  { href: "/wallboard", label: "Wallboard" },
];

export function NavLinks() {
  const path = usePathname();
  return (
    <nav className="flex items-center gap-1">
      {LINKS.map((l) => {
        const active = path.startsWith(l.href);
        return (
          <Link
            key={l.href}
            href={l.href}
            className={`rounded px-2.5 py-1 font-mono text-[11px] uppercase tracking-widest transition ${
              active ? "bg-signal/10 text-signal" : "text-dim hover:text-ink"
            }`}
          >
            {l.label}
          </Link>
        );
      })}
    </nav>
  );
}
