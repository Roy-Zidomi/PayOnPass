"use client";

import { useState } from "react";

import { Button } from "@/components/ui";
import { ApiUnreachable } from "@/lib/api";
import { explain } from "@/lib/explain";

/** Shown in place of content that could not be loaded. */
export function LoadProblem({ error, retry }: { error: Error; retry: () => Promise<unknown> }) {
  const [busy, setBusy] = useState(false);
  return (
    <div className="flex flex-col items-start gap-4 rounded-xl border border-line bg-card p-5 text-sm">
      <div className="space-y-1">
        <p className="font-medium">{explain(error)}</p>
        {error instanceof ApiUnreachable && (
          <p className="text-soft">
            Money in a job does not depend on them. After its deadline, anyone can send the refund
            to the contract directly.
          </p>
        )}
      </div>
      <Button
        look="secondary"
        size="sm"
        busy={busy}
        onClick={() => {
          setBusy(true);
          void retry().finally(() => setBusy(false));
        }}
      >
        Try again
      </Button>
    </div>
  );
}
