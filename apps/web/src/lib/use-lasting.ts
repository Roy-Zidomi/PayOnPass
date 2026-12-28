import { useEffect, useState } from "react";

/** The value once it has stayed the same for a while, and `null` before that. */
export function useLasting<T extends string>(value: T | null, milliseconds: number): T | null {
  const [lasting, setLasting] = useState<T | null>(null);
  useEffect(() => {
    const timer = setTimeout(() => setLasting(value), value === null ? 0 : milliseconds);
    return () => clearTimeout(timer);
  }, [value, milliseconds]);
  return lasting === value ? value : null;
}
