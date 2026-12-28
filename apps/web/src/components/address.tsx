"use client";

import { CHAINS, type SupportedChainId } from "@payonpass/shared";
import { useConnection } from "wagmi";

import { shortHex } from "@/lib/format";
import { useMarket } from "@/lib/queries";

import { TextLink } from "./ui";

function useExplorer(): string | null {
  const market = useMarket();
  return market ? CHAINS[market.chainId as SupportedChainId].explorer : null;
}

/** A wallet or contract, linked to the block explorer when the chain has one. */
export function Address({ value, full = false }: { value: string; full?: boolean }) {
  const explorer = useExplorer();
  const { address } = useConnection();
  if (address?.toLowerCase() === value.toLowerCase()) return <span>You</span>;
  const text = (
    <span title={full ? undefined : value} className="font-mono text-[0.92em] break-all">
      {full ? value : shortHex(value)}
    </span>
  );
  if (!explorer) return text;
  return (
    <TextLink href={`${explorer}/address/${value}`} target="_blank" rel="noreferrer">
      {text}
    </TextLink>
  );
}

export function TransactionLink({ hash }: { hash: string }) {
  const explorer = useExplorer();
  const text = <span className="font-mono text-xs">{shortHex(hash)}</span>;
  if (!explorer) return <span title={hash}>{text}</span>;
  return (
    <TextLink href={`${explorer}/tx/${hash}`} target="_blank" rel="noreferrer">
      {text}
    </TextLink>
  );
}
