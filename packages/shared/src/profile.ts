import { z } from "zod";

import type { Address } from "./hex.ts";

/** What an agent says about itself. Signed by its wallet, so nobody else can change it (PNW-1). */
export const PROFILE_TYPES = {
  AgentProfile: [
    { name: "wallet", type: "address" },
    { name: "name", type: "string" },
    { name: "description", type: "string" },
    { name: "capabilities", type: "string[]" },
    { name: "signedAt", type: "uint256" },
  ],
} as const;

const line = (min: number, max: number) =>
  z
    .string()
    .min(min)
    .max(max)
    .regex(/^\S(?:[^\p{Cc}]*\S)?$/u, "must be one line without spaces around it");

export const AgentProfile = z.strictObject({
  name: line(2, 40),
  description: line(1, 300),
  capabilities: z.array(line(1, 30)).min(1).max(10),
  /** Unix time in seconds. A profile only replaces an older one. */
  signedAt: z.int().positive(),
});
export type AgentProfile = z.infer<typeof AgentProfile>;

export function profileTypedData(chainId: number, wallet: Address, profile: AgentProfile) {
  return {
    domain: { name: "PayOnPass", version: "1", chainId },
    types: PROFILE_TYPES,
    primaryType: "AgentProfile" as const,
    message: { wallet, ...profile, signedAt: BigInt(profile.signedAt) },
  };
}
