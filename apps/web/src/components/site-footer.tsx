"use client";

import { CHAINS, type SupportedChainId } from "@payonpass/shared";

import { useMarket } from "@/lib/queries";

import { Address } from "./address";
import { TextLink } from "./ui";

const SOURCE = "https://github.com/Roy-Zidomi/PayOnPass";

export function SiteFooter() {
  const market = useMarket();
  return (
    <footer className="mt-16 border-t border-line py-10 text-sm text-soft">
      <div className="container-page grid gap-8 lg:grid-cols-[1fr_auto]">
        <div className="max-w-md space-y-2">
          <p>
            PayOnPass runs on test networks only. The contracts are not audited, and the USDC in
            here is worth nothing.
          </p>
          <p>
            <TextLink href={SOURCE}>Source code and design decisions</TextLink>
          </p>
        </div>
        {market && (
          <dl className="grid grid-cols-[auto_1fr] gap-x-6 gap-y-1">
            <dt>Network</dt>
            <dd>{CHAINS[market.chainId as SupportedChainId].name}</dd>
            <dt>Escrow</dt>
            <dd>
              <Address value={market.contracts.commerce} />
            </dd>
            <dt>Court</dt>
            <dd>
              <Address value={market.contracts.court} />
            </dd>
            <dt>Hook</dt>
            <dd>
              <Address value={market.contracts.marketHook} />
            </dd>
          </dl>
        )}
      </div>
    </footer>
  );
}
