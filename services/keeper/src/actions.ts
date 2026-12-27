import {
  type Address,
  agenticCommerceAbi,
  jobStatusFrom,
  marketHookAbi,
  verificationCourtAbi,
} from "@payonpass/shared";
import type { ChainClient, Deployment } from "@payonpass/shared/node";
import { encodeFunctionData, type Hex } from "viem";

/** Everything the keeper does. Each of these can also be done by anyone else, from any wallet. */
export type Action = "finalize" | "rejectNoSubmission" | "claimRefund" | "reclaimPrepaid";

/** The MVP has one round per job. The number is part of the outbox key (PRD 9.3). */
export const ROUND = 1;

/**
 * Asks the contracts what a job needs next. The database only suggests jobs to look at; what is sent
 * depends on the chain alone.
 */
export async function dueAction(
  client: ChainClient,
  deployment: Deployment,
  jobId: bigint,
): Promise<Action | null> {
  const court = { address: deployment.court, abi: verificationCourtAbi } as const;
  const [job, round, prepaid, canFinalize, block] = await Promise.all([
    client.readContract({
      address: deployment.commerce,
      abi: agenticCommerceAbi,
      functionName: "getJob",
      args: [jobId],
    }),
    client.readContract({ ...court, functionName: "roundOf", args: [jobId] }),
    client.readContract({ ...court, functionName: "prepaidOf", args: [jobId] }),
    client.readContract({ ...court, functionName: "canFinalize", args: [jobId] }),
    client.getBlock({ blockTag: "latest" }),
  ]);
  if (job.evaluator.toLowerCase() !== deployment.court) return null;
  if (job.hook.toLowerCase() !== deployment.marketHook) return null;

  // A verdict comes before a refund: if the votes are in, they decide, even after expiry.
  if (canFinalize) return "finalize";
  const status = jobStatusFrom(job.status);
  if (status === "funded" || status === "submitted") {
    if (block.timestamp >= job.expiredAt) return "claimRefund";
    if (status === "submitted") return null;
    const deadline = await client.readContract({
      address: deployment.marketHook,
      abi: marketHookAbi,
      functionName: "submitDeadline",
      args: [job.expiredAt],
    });
    return block.timestamp > deadline ? "rejectNoSubmission" : null;
  }
  const ended = status === "rejected" || status === "expired";
  return ended && prepaid > 0n && round.commitDeadline === 0n ? "reclaimPrepaid" : null;
}

export function encodeAction(
  deployment: Deployment,
  action: Action,
  jobId: bigint,
): { to: Address; data: Hex } {
  if (action === "claimRefund") {
    return {
      to: deployment.commerce,
      data: encodeFunctionData({ abi: agenticCommerceAbi, functionName: action, args: [jobId] }),
    };
  }
  return {
    to: deployment.court,
    data: encodeFunctionData({ abi: verificationCourtAbi, functionName: action, args: [jobId] }),
  };
}
