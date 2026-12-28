import type { TestResult } from "@payonpass/shared";
import { Check, CircleHelp, Minus, X } from "lucide-react";

import { cx } from "@/lib/cx";

const RESULTS = {
  passed: { Icon: Check, ink: "text-pass" },
  failed: { Icon: X, ink: "text-fail" },
  skipped: { Icon: Minus, ink: "text-faint" },
  missing: { Icon: CircleHelp, ink: "text-faint" },
} as const satisfies Record<TestResult, unknown>;

export function ResultIcon({ result }: { result: TestResult }) {
  const { Icon, ink } = RESULTS[result];
  return (
    <span className={cx("inline-grid size-5 place-items-center", ink)}>
      <Icon aria-hidden size={16} strokeWidth={1.75} />
      <span className="sr-only">{result}</span>
    </span>
  );
}

interface Row {
  name: string;
  role: "mustPass" | "mustNotBreak";
  results: readonly TestResult[];
}

const LABELS = { mustPass: "Has to pass", mustNotBreak: "Has to keep passing" };

/** One row per test, one column per run. */
export function TestTable({
  tests,
  caption,
  labels = LABELS,
}: {
  tests: readonly Row[];
  caption: string;
  labels?: Record<Row["role"], string>;
}) {
  const runs = Math.max(0, ...tests.map((test) => test.results.length));
  return (
    <div className="overflow-x-auto rounded-xl border border-line bg-card">
      <table className="w-full text-sm">
        <caption className="sr-only">{caption}</caption>
        <thead>
          <tr className="text-soft">
            <th scope="col" className="px-4 py-3 text-start font-normal sm:px-5">
              Test
            </th>
            {Array.from({ length: runs }, (_, run) => (
              <th
                key={run}
                scope="col"
                className="w-12 px-1 py-3 text-center font-normal last:w-16 last:pe-5"
              >
                <span className="sr-only">Run </span>
                {run + 1}
              </th>
            ))}
          </tr>
        </thead>
        {(["mustPass", "mustNotBreak"] as const).map((role) => {
          const rows = tests.filter((test) => test.role === role);
          return rows.length === 0 ? null : (
            <tbody key={role}>
              <tr>
                <th
                  scope="rowgroup"
                  colSpan={runs + 1}
                  className="border-t border-line bg-page px-4 py-2 text-start text-xs font-normal text-soft sm:px-5"
                >
                  {labels[role]}
                </th>
              </tr>
              {rows.map(({ name, results }) => (
                <tr key={name} className="border-t border-line">
                  <th
                    scope="row"
                    className="px-4 py-2.5 text-start font-normal break-words sm:px-5"
                  >
                    {name}
                  </th>
                  {results.map((result, run) => (
                    <td key={run} className="px-1 text-center last:pe-5">
                      <ResultIcon result={result} />
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          );
        })}
      </table>
    </div>
  );
}
