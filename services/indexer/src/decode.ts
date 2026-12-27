import { agenticCommerceAbi, marketHookAbi, verificationCourtAbi } from "@payonpass/shared";
import { type Log, parseEventLogs } from "viem";

const ABI = [...agenticCommerceAbi, ...verificationCourtAbi, ...marketHookAbi] as const;

/** An event as it is stored. Amounts and ids are decimal strings, addresses are lowercase. */
export interface ChainEvent {
  blockHash: string;
  blockNumber: bigint;
  txHash: string;
  logIndex: number;
  name: string;
  jobId: bigint | null;
  payload: Record<string, string | number>;
}

export interface StoredEvent extends ChainEvent {
  blockTime: bigint;
}

/** Turns raw logs of the three market contracts into events. Unknown logs are skipped. */
export function decodeLogs(logs: Log<bigint, number, false>[]): ChainEvent[] {
  return parseEventLogs({ abi: ABI, logs }).map((log) => {
    const args = log.args as Record<string, unknown>;
    return {
      blockHash: log.blockHash,
      blockNumber: log.blockNumber,
      txHash: log.transactionHash,
      logIndex: log.logIndex,
      name: log.eventName,
      jobId: typeof args.jobId === "bigint" ? args.jobId : null,
      payload: Object.fromEntries(
        Object.entries(args)
          .filter(([key]) => key !== "jobId")
          .map(([key, value]) => [key, plain(value)]),
      ),
    };
  });
}

function plain(value: unknown): string | number {
  if (typeof value === "bigint") return value.toString();
  if (typeof value === "number") return value;
  // Job descriptions are free text, everything else that is a string is hex.
  if (typeof value === "string")
    return /^0x[0-9a-fA-F]*$/.test(value) ? value.toLowerCase() : value;
  throw new TypeError(`unexpected event argument of type ${typeof value}`);
}
