"use client";

import { CHAINS, formatUsdc, type SupportedChainId } from "@payonpass/shared";
import { ChevronDown, Wallet, X } from "lucide-react";
import { type ComponentProps, useEffect, useRef, useState } from "react";
import { type Connector, useConnect, useConnection, useConnectors, useDisconnect } from "wagmi";

import { shortHex } from "@/lib/format";
import { LOCAL_WALLETS } from "@/lib/local-wallet";
import { useBalance, useMarket } from "@/lib/queries";

import { Menu } from "./menu";
import { Button, Placeholder, Problem } from "./ui";

const HOW_TO_GET_TEST_MONEY = "https://docs.base.org/get-started/get-funds";

/** The wallet in the top bar: connect, or see what is connected. */
export function WalletMenu() {
  const { address, status } = useConnection();
  const { mutate: disconnect } = useDisconnect();
  const market = useMarket();
  const balance = useBalance();

  if (status === "reconnecting") return <Placeholder className="h-9 w-32" />;
  if (!address) return <ConnectButton size="sm" look="secondary" />;
  const chain = market && CHAINS[market.chainId as SupportedChainId];
  return (
    <Menu
      label={`Wallet ${shortHex(address.toLowerCase())}`}
      buttonClassName="flex h-9 items-center gap-2 rounded-lg border border-line-strong bg-card px-3 font-mono text-xs transition-colors hover:bg-page"
      button={
        <>
          {shortHex(address.toLowerCase())}
          <ChevronDown aria-hidden size={16} strokeWidth={1.5} className="text-faint" />
        </>
      }
      className="w-72"
    >
      <dl className="space-y-2 p-3 text-sm">
        <div className="flex justify-between gap-4">
          <dt className="text-soft">Balance</dt>
          <dd className="font-mono tabular-nums">
            {balance === undefined ? "\u2026" : formatUsdc(balance)} USDC
          </dd>
        </div>
        <div className="flex justify-between gap-4">
          <dt className="text-soft">Network</dt>
          <dd>{chain?.name ?? "\u2026"}</dd>
        </div>
      </dl>
      <div className="border-t border-line pt-2">
        {chain?.explorer && (
          <a
            href={HOW_TO_GET_TEST_MONEY}
            target="_blank"
            rel="noreferrer"
            className="flex h-10 items-center rounded-lg px-3 text-sm transition-colors hover:bg-page"
          >
            Get test USDC and test ETH
          </a>
        )}
        <button
          type="button"
          onClick={() => disconnect({})}
          className="flex h-10 w-full items-center rounded-lg px-3 text-sm transition-colors hover:bg-page"
        >
          Disconnect
        </button>
      </div>
    </Menu>
  );
}

export function ConnectButton({
  children = "Connect wallet",
  ...look
}: Pick<ComponentProps<typeof Button>, "size" | "look"> & { children?: string }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button {...look} onClick={() => setOpen(true)}>
        {children}
      </Button>
      {open && <ConnectDialog onClose={() => setOpen(false)} />}
    </>
  );
}

function ConnectDialog({ onClose }: { onClose: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const connectors = useConnectors();
  const { mutate: connect, error, isPending, variables } = useConnect();

  useEffect(() => dialog.current?.showModal(), []);

  const wallets = usableWallets(connectors);
  const local = connectors.filter((connector) => connector.type === "local");
  const choose = (connector: Connector) =>
    connect({ connector }, { onSuccess: () => dialog.current?.close() });
  const row = (connector: Connector, name: string, note?: string) => (
    <li key={connector.uid}>
      <button
        type="button"
        disabled={isPending}
        onClick={() => choose(connector)}
        className="flex min-h-14 w-full items-center gap-3 rounded-lg px-3 py-2 text-start transition-colors hover:bg-page disabled:opacity-60"
      >
        {connector.icon ? (
          // A data URL from the wallet itself, so there is nothing for next/image to do.
          <img src={connector.icon} alt="" className="size-6 rounded-md" />
        ) : (
          <Wallet aria-hidden size={18} strokeWidth={1.5} className="mx-0.5 text-faint" />
        )}
        <span>
          <span className="block text-sm font-medium">{name}</span>
          {note && <span className="block text-sm text-soft">{note}</span>}
        </span>
        {isPending && variables.connector === connector && (
          <span className="ms-auto text-xs text-faint">Check your wallet</span>
        )}
      </button>
    </li>
  );

  return (
    <dialog
      ref={dialog}
      onClose={onClose}
      onClick={(event) => {
        if (event.target === dialog.current) dialog.current.close();
      }}
      aria-labelledby="connect-title"
      className="enter w-[min(26rem,calc(100vw-2rem))] rounded-xl bg-card p-0 shadow-float backdrop:bg-ink/40"
    >
      <div className="space-y-4 p-5">
        <div className="flex items-center justify-between">
          <h2 id="connect-title" className="text-lg">
            Connect a wallet
          </h2>
          <button
            type="button"
            aria-label="Close"
            onClick={() => dialog.current?.close()}
            className="-me-2 grid size-9 place-items-center rounded-lg text-faint transition-colors hover:bg-page hover:text-ink"
          >
            <X aria-hidden size={18} strokeWidth={1.5} />
          </button>
        </div>
        {local.length > 0 && (
          <div className="space-y-1">
            <p className="text-sm text-soft">
              Test wallets of the local chain. They need no extension and hold no real money.
            </p>
            <ul className="-mx-3">
              {LOCAL_WALLETS.map(({ id, name, note }) => {
                const connector = local.find((candidate) => candidate.id === id);
                return connector ? row(connector, name, note) : null;
              })}
            </ul>
          </div>
        )}
        {wallets.length > 0 && (
          <div className="space-y-1">
            {local.length > 0 && <p className="text-sm text-soft">Wallets in this browser</p>}
            <ul className="-mx-3">
              {wallets.map((connector) =>
                row(connector, connector.id === "injected" ? "Browser wallet" : connector.name),
              )}
            </ul>
          </div>
        )}
        {wallets.length === 0 && local.length === 0 && (
          <p className="text-sm text-soft">
            There is no wallet in this browser. Install one that supports Base Sepolia, then reload
            this page.
          </p>
        )}
        <Problem error={error} />
      </div>
    </dialog>
  );
}

/** Wallets that announce themselves (EIP-6963), or the one that does not when there is no other. */
function usableWallets(connectors: readonly Connector[]): Connector[] {
  const injected = connectors.filter((connector) => connector.type === "injected");
  const announced = injected.filter((connector) => connector.id !== "injected");
  if (announced.length > 0) return announced;
  return typeof window !== "undefined" && "ethereum" in window ? injected : [];
}
