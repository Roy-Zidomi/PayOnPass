"use client";

import { Check, Copy as CopyIcon } from "lucide-react";
import { useEffect, useState } from "react";

/** A line to copy, with the button at its end. */
export function CopyLine({ text, label }: { text: string; label: string }) {
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    if (!copied) return;
    const timer = setTimeout(() => setCopied(false), 2000);
    return () => clearTimeout(timer);
  }, [copied]);
  const Icon = copied ? Check : CopyIcon;
  return (
    <div className="flex items-center gap-2 rounded-lg bg-well py-1 ps-3.5 pe-1">
      <code
        tabIndex={0}
        className="min-w-0 flex-1 overflow-x-auto py-2 font-mono text-xs whitespace-nowrap"
      >
        {text}
      </code>
      <button
        type="button"
        aria-label={copied ? "Copied" : label}
        onClick={() => void navigator.clipboard.writeText(text).then(() => setCopied(true))}
        className="grid size-9 shrink-0 place-items-center rounded-md text-faint transition-colors hover:bg-line hover:text-ink"
      >
        <Icon aria-hidden size={16} strokeWidth={1.5} />
      </button>
    </div>
  );
}
