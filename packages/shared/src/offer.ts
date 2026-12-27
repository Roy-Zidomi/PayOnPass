import { encodeAbiParameters, hashTypedData, type Hex, type TypedDataDomain } from "viem";

import type { Address, Hex32 } from "./hex.ts";

/** Same struct as `MarketHook.Offer`. A change here must be a change there. */
export const OFFER_TYPES = {
  Offer: [
    { name: "jobId", type: "uint256" },
    { name: "specHash", type: "bytes32" },
    { name: "provider", type: "address" },
    { name: "price", type: "uint256" },
    { name: "workSeconds", type: "uint256" },
    { name: "expiresAt", type: "uint256" },
  ],
} as const;

export interface Offer {
  jobId: bigint;
  specHash: Hex32;
  provider: Address;
  price: bigint;
  workSeconds: bigint;
  expiresAt: bigint;
}

export function offerDomain(chainId: number, marketHook: Address): TypedDataDomain {
  return { name: "PayOnPass", version: "1", chainId, verifyingContract: marketHook };
}

export function offerTypedData(chainId: number, marketHook: Address, offer: Offer) {
  return {
    domain: offerDomain(chainId, marketHook),
    types: OFFER_TYPES,
    primaryType: "Offer" as const,
    message: offer,
  };
}

/** The `optParams` of `setProvider`, which `MarketHook` decodes as `(Offer, bytes)`. */
export function encodeAcceptedOffer(offer: Offer, signature: Hex): Hex {
  return encodeAbiParameters(
    [{ type: "tuple", components: OFFER_TYPES.Offer }, { type: "bytes" }],
    [offer, signature],
  );
}

export function hashOffer(chainId: number, marketHook: Address, offer: Offer): Hex32 {
  return hashTypedData(offerTypedData(chainId, marketHook, offer));
}
