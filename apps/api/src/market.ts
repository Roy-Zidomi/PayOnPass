import {
  type Address,
  agenticCommerceAbi,
  marketHookAbi,
  type MarketConfig,
  verificationCourtAbi,
} from "@payonpass/shared";
import type { ChainClient, Deployment } from "@payonpass/shared/node";

/** Rules that were fixed when the contracts were deployed. Only `paused` can change. */
export async function readMarket(
  client: ChainClient,
  deployment: Deployment,
): Promise<MarketConfig> {
  const court = { address: deployment.court, abi: verificationCourtAbi } as const;
  const hook = { address: deployment.marketHook, abi: marketHookAbi } as const;
  const commerce = { address: deployment.commerce, abi: agenticCommerceAbi } as const;
  const [
    panel,
    quorum,
    feePerVote,
    verificationFee,
    commit,
    reveal,
    settlement,
    maxBudget,
    fee,
    paused,
  ] = await Promise.all([
    client.readContract({ ...court, functionName: "panel" }),
    client.readContract({ ...court, functionName: "quorum" }),
    client.readContract({ ...court, functionName: "feePerVote" }),
    client.readContract({ ...court, functionName: "verificationFee" }),
    client.readContract({ ...court, functionName: "commitDuration" }),
    client.readContract({ ...court, functionName: "revealDuration" }),
    client.readContract({ ...hook, functionName: "settlementWindow" }),
    client.readContract({ ...hook, functionName: "maxBudget" }),
    client.readContract({ ...commerce, functionName: "platformFeeBps" }),
    client.readContract({ ...commerce, functionName: "paused" }),
  ]);
  return {
    chainId: deployment.chainId,
    contracts: {
      usdc: deployment.usdc,
      commerce: deployment.commerce,
      court: deployment.court,
      marketHook: deployment.marketHook,
    },
    panel: panel.map((verifier) => verifier.toLowerCase() as Address),
    quorum: Number(quorum),
    feePerVote: feePerVote.toString(),
    verificationFee: verificationFee.toString(),
    platformFeeBps: Number(fee),
    maxBudget: maxBudget.toString(),
    commitSeconds: Number(commit),
    revealSeconds: Number(reveal),
    settlementSeconds: Number(settlement),
    paused,
  };
}
