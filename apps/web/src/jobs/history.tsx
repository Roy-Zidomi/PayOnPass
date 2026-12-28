import type { HistoryEntry } from "@payonpass/shared";

import { TransactionLink } from "@/components/address";
import { Moment } from "@/components/time";
import { historySteps } from "@/lib/history";

import { Section } from "./section";

export function History({ history }: { history: readonly HistoryEntry[] }) {
  const steps = historySteps(history).reverse();
  return (
    <Section title="History" aside="Newest first, read from the chain">
      <ol className="divide-y divide-line overflow-hidden rounded-xl border border-line bg-card">
        {steps.map(({ txHash, time, final, lines }) => (
          <li
            key={txHash}
            className="grid gap-x-6 gap-y-1 px-4 py-3 text-sm sm:grid-cols-[7rem_1fr_auto] sm:px-5"
          >
            <span className="text-faint tabular-nums">
              <Moment at={time} />
            </span>
            <ul>
              {lines.map((line) => (
                <li key={line}>{line}</li>
              ))}
            </ul>
            <span className="flex gap-3 text-soft sm:justify-end">
              {!final && <span className="text-faint">Provisional</span>}
              <TransactionLink hash={txHash} />
            </span>
          </li>
        ))}
      </ol>
    </Section>
  );
}
