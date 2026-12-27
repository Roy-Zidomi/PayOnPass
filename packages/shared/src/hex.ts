import { z } from "zod";

/** 32 bytes as lowercase hex with a 0x prefix, the form every hash takes on-chain and in JSON. */
export const Hex32 = z
  .string()
  .regex(/^0x[0-9a-f]{64}$/, "expected 0x followed by 64 lowercase hex digits");
export type Hex32 = `0x${string}`;

export const Address = z.string().regex(/^0x[0-9a-fA-F]{40}$/, "expected a 20 byte address");
export type Address = `0x${string}`;

/** Token amount in base units, carried as a decimal string because JSON numbers lose precision. */
export const AmountString = z
  .string()
  .regex(/^(0|[1-9][0-9]{0,37})$/, "expected an integer amount in base units");
