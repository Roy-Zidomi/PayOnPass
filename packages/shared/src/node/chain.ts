import { type Chain, createPublicClient, http, type HttpTransport, type PublicClient } from "viem";
import { baseSepolia, foundry } from "viem/chains";

import type { SupportedChainId } from "../chains.ts";
import type { Deployment } from "./config.ts";

export const VIEM_CHAINS: Record<SupportedChainId, Chain> = { 31337: foundry, 84532: baseSepolia };

export type ChainClient = PublicClient<HttpTransport, Chain>;

/** Connects and makes sure that this is the right chain and that the contracts are really there. */
export async function connectChain(rpcUrl: string, deployment: Deployment): Promise<ChainClient> {
  const client = createPublicClient({
    chain: VIEM_CHAINS[deployment.chainId],
    // Four retries take more than two seconds. Public RPCs count requests per second.
    transport: http(rpcUrl, { batch: { batchSize: 50 }, retryCount: 4, timeout: 15_000 }),
    // Otherwise viem answers repeated questions about the newest block from memory.
    cacheTime: 0,
  });
  const chainId = await client.getChainId();
  if (chainId !== deployment.chainId) {
    throw new Error(`the RPC serves chain ${chainId}, the deployment is on ${deployment.chainId}`);
  }
  for (const name of ["commerce", "court", "marketHook"] as const) {
    if (!(await client.getCode({ address: deployment[name] }))) {
      throw new Error(`there is no ${name} contract at ${deployment[name]} on chain ${chainId}`);
    }
  }
  return client;
}
