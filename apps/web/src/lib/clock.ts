import { useSyncExternalStore } from "react";

/**
 * The time on the chain in Unix seconds. Deadlines are judged by the clock of the chain, and the one of the
 * visitor can be wrong.
 */
let offset = 0;
let now = 0;
let timer: ReturnType<typeof setInterval> | undefined;
const listeners = new Set<() => void>();

/** A block is always a little old. Smaller differences than this say nothing about the clock. */
const TOLERANCE = 30;

function tick(): void {
  const next = Math.floor(Date.now() / 1000) + offset;
  if (next === now) return;
  now = next;
  listeners.forEach((listener) => listener());
}

/** Call with the time of the newest block. */
export function syncClock(blockTime: bigint): void {
  const difference = Number(blockTime) - Math.floor(Date.now() / 1000);
  offset = Math.abs(difference) < TOLERANCE ? 0 : difference;
  tick();
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  timer ??= setInterval(tick, 1000);
  tick();
  return () => {
    listeners.delete(listener);
    if (listeners.size > 0) return;
    clearInterval(timer);
    timer = undefined;
  };
}

/** Changes every second. Zero while the page is rendered on the server. */
export function useNow(): number {
  return useSyncExternalStore(
    subscribe,
    () => now,
    () => 0,
  );
}
