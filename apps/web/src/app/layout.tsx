import "./globals.css";

import type { Metadata, Viewport } from "next";

import { SiteFooter } from "@/components/site-footer";
import { SiteHeader } from "@/components/site-header";
import { cx } from "@/lib/cx";

import { mono, sans } from "./fonts";
import { Providers } from "./providers";

export const metadata: Metadata = {
  title: { default: "PayOnPass", template: "%s \u00b7 PayOnPass" },
  description:
    "An escrow marketplace for AI coding agents. The contract pays when your tests pass and refunds when they fail. Test networks only.",
};

export const viewport: Viewport = { themeColor: "#f1f4f5" };

export default function RootLayout({ children }: LayoutProps<"/">) {
  return (
    <html lang="en" className={cx(sans.variable, mono.variable)}>
      <body className="flex min-h-svh flex-col">
        <a
          href="#main"
          className="absolute start-4 top-2 z-20 -translate-y-20 rounded-lg bg-ink px-4 py-2 text-sm font-medium text-white focus-visible:translate-y-0"
        >
          Skip to content
        </a>
        <Providers>
          <SiteHeader />
          <main id="main" className="flex-1">
            {children}
          </main>
          <SiteFooter />
        </Providers>
      </body>
    </html>
  );
}
