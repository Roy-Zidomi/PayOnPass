/** The only chains this project runs on. Every service checks against this list when it starts. */
export const CHAINS = {
  31337: { name: "Local chain", explorer: null, usdcName: "Test USDC" },
  84532: { name: "Base Sepolia", explorer: "https://sepolia.basescan.org", usdcName: "USDC" },
} as const;
export type SupportedChainId = keyof typeof CHAINS;

export const LOCAL_CHAIN_ID = 31337;

export function requireSupportedChain(chainId: number): SupportedChainId {
  if (!(chainId in CHAINS)) {
    throw new Error(`chain ${chainId} is not supported. PayOnPass runs on test networks only.`);
  }
  return chainId as SupportedChainId;
}
