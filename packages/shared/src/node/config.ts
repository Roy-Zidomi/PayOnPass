import { readFileSync } from "node:fs";

import { z } from "zod";

import { requireSupportedChain, type SupportedChainId } from "../chains.ts";
import { Address } from "../hex.ts";

/** Reads a required setting. The message names the variable and never its value. */
export function env(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`${name} is not set. See .env.example.`);
  return value;
}

export function envOr(name: string, fallback: string): string {
  const value = process.env[name];
  return value === undefined || value === "" ? fallback : value;
}

/** Addresses of one deployment, all in lowercase. Written by contracts/script/Deploy.s.sol. */
export interface Deployment {
  chainId: SupportedChainId;
  startBlock: bigint;
  usdc: Address;
  commerce: Address;
  court: Address;
  marketHook: Address;
}

const LowercaseAddress = Address.transform((value) => value.toLowerCase() as Address);
const DeploymentFile = z.object({
  chainId: z.int(),
  startBlock: z.int().min(0),
  usdc: LowercaseAddress,
  commerce: LowercaseAddress,
  court: LowercaseAddress,
  marketHook: LowercaseAddress,
});

export function readDeployment(file: string): Deployment {
  const data = DeploymentFile.parse(JSON.parse(readFileSync(file, "utf8")));
  return {
    ...data,
    chainId: requireSupportedChain(data.chainId),
    startBlock: BigInt(data.startBlock),
  };
}
