import canonicalize from "canonicalize";
import { bytesToHex, keccak256, sha256, stringToBytes } from "viem";

import type { Hex32 } from "./hex.ts";

/**
 * RFC 8785 canonical JSON. Two parties that hold the same data get the same bytes, whatever the key order
 * or whitespace of the file they read.
 */
export function canonicalJson(value: unknown): string {
  const text = canonicalize(value);
  if (text === undefined) throw new TypeError("value has no JSON representation");
  return text;
}

/** Hash written into the job description on-chain (PRD 8.1). */
export function specHashOf(spec: unknown): Hex32 {
  return keccak256(stringToBytes(canonicalJson(spec)));
}

/**
 * Hash of a verifier's evidence. SHA-256 because the evidence file is stored under its SHA-256, so the value
 * a verifier votes for on-chain is also the name of the file that explains the vote.
 */
export function resultHashOf(evidence: unknown): Hex32 {
  return sha256(stringToBytes(canonicalJson(evidence)));
}

/** Content address of an artifact, and the `deliverable` a provider submits. */
export function artifactHashOf(bytes: Uint8Array): Hex32 {
  return bytesToHex(sha256(bytes, "bytes"));
}
