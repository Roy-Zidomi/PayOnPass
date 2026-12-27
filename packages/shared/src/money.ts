/** USDC has six decimals, on Base Sepolia and in the local stand-in. */
export const USDC_DECIMALS = 6;
const UNIT = 10n ** BigInt(USDC_DECIMALS);

/** `50000000n` becomes `50.00`. Digits beyond cents are kept only when they are not zero. */
export function formatUsdc(amount: bigint): string {
  const sign = amount < 0n ? "\u2212" : "";
  const absolute = amount < 0n ? -amount : amount;
  const whole = (absolute / UNIT).toLocaleString("en-US");
  const fraction = (absolute % UNIT)
    .toString()
    .padStart(USDC_DECIMALS, "0")
    .replace(/0{1,4}$/, "");
  return `${sign}${whole}.${fraction}`;
}

/** Parses what a person types. Returns `null` instead of guessing, and never goes through a float. */
export function parseUsdc(text: string): bigint | null {
  const match = /^([0-9]{1,12})(?:\.([0-9]{1,6}))?$/.exec(text.trim());
  if (!match) return null;
  const [, whole = "0", fraction = ""] = match;
  return BigInt(whole) * UNIT + BigInt(fraction.padEnd(USDC_DECIMALS, "0"));
}
