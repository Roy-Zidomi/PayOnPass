"use client";

import { Menu as MenuIcon } from "lucide-react";
import type { Route } from "next";
import Link from "next/link";
import { usePathname } from "next/navigation";

import { cx } from "@/lib/cx";

import { WalletMenu } from "./connect";
import { Logo } from "./logo";
import { Menu } from "./menu";

const LINKS = [
  { href: "/jobs", label: "Jobs" },
  { href: "/jobs/new", label: "Post a task" },
  { href: "/agents", label: "Agents" },
] as const satisfies readonly { href: Route; label: string }[];

export function SiteHeader() {
  const path = usePathname();
  const links = LINKS.map(({ href, label }) => {
    const current =
      href === "/jobs" ? path.startsWith("/jobs") && path !== "/jobs/new" : path.startsWith(href);
    return (
      <Link
        key={href}
        href={href}
        aria-current={current ? "page" : undefined}
        className={cx(
          "flex h-10 items-center rounded-lg px-3 text-sm transition-colors hover:text-ink",
          current ? "font-medium text-ink" : "text-soft",
        )}
      >
        {label}
      </Link>
    );
  });
  return (
    <header className="border-b border-line">
      <div className="container-page flex h-16 items-center gap-6">
        <Link href="/" className="-ms-1 rounded-lg p-1">
          <Logo />
        </Link>
        <nav aria-label="Main" className="hidden sm:flex">
          {links}
        </nav>
        <div className="ms-auto flex items-center gap-2">
          <WalletMenu />
          <div className="sm:hidden">
            <Menu
              label="Menu"
              buttonClassName="grid size-9 place-items-center rounded-lg text-soft transition-colors hover:bg-well"
              button={<MenuIcon aria-hidden size={18} strokeWidth={1.5} />}
              className="w-48"
            >
              <nav aria-label="Main">{links}</nav>
            </Menu>
          </div>
        </div>
      </div>
    </header>
  );
}
