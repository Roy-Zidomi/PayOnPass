"use client";

import { useNow } from "@/lib/clock";
import { formatDuration, formatMoment } from "@/lib/format";

/** `in 42 min` or `3 min ago`, with the exact time next to it. */
export function Countdown({ to }: { to: number }) {
  const now = useNow();
  if (now === 0) return null;
  const left = to - now;
  return (
    <time dateTime={new Date(to * 1000).toISOString()} className="tabular-nums">
      {left > 0 ? `in ${formatDuration(left)}` : `${formatDuration(-left)} ago`}
      <span className="block text-xs text-faint">{formatMoment(to)}</span>
    </time>
  );
}

export function Moment({ at }: { at: number }) {
  const now = useNow();
  if (now === 0) return null;
  return <time dateTime={new Date(at * 1000).toISOString()}>{formatMoment(at)}</time>;
}
