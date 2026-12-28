import { COURT_VERDICTS, formatUsdc, type HistoryEntry } from "@payonpass/shared";

import { formatDuration, shortHex } from "./format";

export interface HistoryStep {
  txHash: string;
  time: number;
  final: boolean;
  lines: string[];
}

/** What happened on the chain, one step per transaction, oldest first. */
export function historySteps(history: readonly HistoryEntry[]): HistoryStep[] {
  const steps = new Map<string, HistoryStep>();
  const funded = history.some(({ name }) => name === "JobFunded");
  for (const entry of history) {
    const line = describe(entry, funded);
    if (!line) continue;
    const step = steps.get(entry.txHash) ?? {
      txHash: entry.txHash,
      time: entry.time,
      final: entry.finality === "finalized",
      lines: [],
    };
    step.lines.push(line);
    steps.set(entry.txHash, step);
  }
  return [...steps.values()];
}

/** `null` for events that repeat what another one in the same transaction says. */
function describe({ name, payload }: HistoryEntry, funded: boolean): string | null {
  const usdc = (key: string) => `${formatUsdc(BigInt(payload[key] ?? 0))} USDC`;
  const verifier = () => `Verifier ${shortHex(String(payload.verifier))}`;
  switch (name) {
    case "JobCreated":
      return "Job posted";
    case "OfferAccepted":
      return `Offer accepted: ${usdc("price")} for up to ${formatDuration(Number(payload.workSeconds))} of work`;
    case "BudgetSet":
      return `Budget set to ${usdc("amount")}`;
    case "VerificationPrepaid":
      return `${usdc("amount")} prepaid for verification`;
    case "JobFunded":
      return `${usdc("amount")} locked in the contract`;
    case "JobSubmitted":
      return "Patch handed in";
    case "RoundOpened":
      return "Verifiers can lock their votes";
    case "VoteCommitted":
      return `${verifier()} locked its vote`;
    case "RevealStarted":
      return "Votes can be opened";
    case "VoteRevealed":
      return `${verifier()} voted ${verdictOf(payload.verdict)}`;
    case "VerdictFinalized":
      return `Verdict: ${verdictOf(payload.verdict)}`;
    case "VerifierPaid":
      return `${verifier()} earned ${usdc("amount")}`;
    case "PaymentReleased":
      return `${usdc("amount")} paid to the agent`;
    case "PlatformFeeAccrued":
      return `${usdc("amount")} kept by the platform`;
    case "JobRejected":
      return funded ? "Job closed" : "Job cancelled by the client";
    case "JobExpired":
      return "Deadline passed";
    case "NoSubmissionRejected":
      return "No patch arrived in time";
    case "Refunded":
      return `${usdc("amount")} returned to the client`;
    case "VerificationFeeReturned":
      return `${usdc("amount")} of the verification fee returned to the client`;
    default:
      return null;
  }
}

function verdictOf(value: string | number | undefined): string {
  return COURT_VERDICTS[Number(value)] ?? "unknown";
}
