/**
 * BottomNav — Arabic RTL mobile bottom navigation (PWA, B02 workstream C).
 *
 * Home / My groups / My reservations / Account, using the existing
 * routes. Fixed to the bottom on mobile widths only (hidden on md+
 * where the header nav suffices), with safe-area handling
 * (env(safe-area-inset-bottom)), ≥44px touch targets, active-state
 * indication (aria-current + primary colour), and full keyboard
 * accessibility (native links, visible focus). The layout adds bottom
 * padding on mobile so this bar never overlaps page content.
 */
"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";

const ITEMS = [
  { href: "/", label: "الرئيسية", testId: "nav-home", icon: "home" },
  { href: "/my-groups", label: "مجموعاتي", testId: "nav-my-groups", icon: "groups" },
  { href: "/my-reservations", label: "حجوزاتي", testId: "nav-my-reservations", icon: "reservations" },
  { href: "/account", label: "حسابي", testId: "nav-account", icon: "account" },
] as const;

function NavIcon({ kind }: { kind: (typeof ITEMS)[number]["icon"] }) {
  const common = {
    width: 22,
    height: 22,
    viewBox: "0 0 24 24",
    fill: "none",
    stroke: "currentColor",
    strokeWidth: 2,
    strokeLinecap: "round",
    strokeLinejoin: "round",
    "aria-hidden": true,
  } as const;
  switch (kind) {
    case "home":
      return (
        <svg {...common}>
          <path d="M3 10.5 12 3l9 7.5" />
          <path d="M5 9.5V21h14V9.5" />
        </svg>
      );
    case "groups":
      return (
        <svg {...common}>
          <circle cx="9" cy="8" r="3.5" />
          <path d="M2.5 20c.8-3.2 3.4-5 6.5-5s5.7 1.8 6.5 5" />
          <circle cx="17" cy="9" r="2.5" />
          <path d="M16 15.2c2.6.3 4.7 1.9 5.5 4.8" />
        </svg>
      );
    case "reservations":
      return (
        <svg {...common}>
          <rect x="3" y="5" width="18" height="16" rx="2" />
          <path d="M3 10h18" />
          <path d="M8 3v4M16 3v4" />
          <path d="m9 16 2 2 4-4" />
        </svg>
      );
    case "account":
      return (
        <svg {...common}>
          <circle cx="12" cy="8" r="4" />
          <path d="M4.5 21c1-4 4-6 7.5-6s6.5 2 7.5 6" />
        </svg>
      );
  }
}

export default function BottomNav() {
  const pathname = usePathname();
  return (
    <nav
      aria-label="التنقل السفلي"
      data-testid="bottom-nav"
      className="fixed inset-x-0 bottom-0 z-40 border-t border-border bg-card md:hidden"
      style={{ paddingBottom: "env(safe-area-inset-bottom, 0px)" }}
    >
      <ul className="mx-auto grid max-w-5xl grid-cols-4">
        {ITEMS.map((item) => {
          const active =
            item.href === "/" ? pathname === "/" : pathname === item.href || pathname.startsWith(`${item.href}/`);
          return (
            <li key={item.href}>
              <Link
                href={item.href}
                data-testid={item.testId}
                aria-current={active ? "page" : undefined}
                className={`flex min-h-[56px] flex-col items-center justify-center gap-1 py-2 text-xs font-bold ${
                  active ? "text-primary" : "text-muted hover:text-primary"
                }`}
              >
                <NavIcon kind={item.icon} />
                <span>{item.label}</span>
              </Link>
            </li>
          );
        })}
      </ul>
    </nav>
  );
}
