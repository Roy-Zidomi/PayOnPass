"use client";

import { formatUsdc } from "@payonpass/shared";
import { useEffect, useState } from "react";

import { Bar } from "@/components/bar";
import { cx } from "@/lib/cx";

import styles from "./bench.module.css";
import { type Ending, ENDINGS, type Scene, scenesOf } from "./story";

const SCENE_MS = 1500;

const PARTIES = [
  ["client", "You"],
  ["contract", "Contract"],
  ["agent", "Agent"],
  ["platform", "Platform"],
  ["verifiers", "Verifiers"],
] as const satisfies readonly (readonly [keyof Scene["balances"], string])[];

/** Lets a visitor try what happens to the money. Follows the contract rules, but sends nothing. */
export function Bench() {
  const [ending, setEnding] = useState<Ending | null>(null);
  const [step, setStep] = useState(0);
  const scenes = scenesOf(ending ?? "passes");
  const scene = scenes[step]!;
  const last = scenes.length - 1;

  useEffect(() => {
    if (!ending || step === last) return;
    const timer = setTimeout(() => setStep(step + 1), SCENE_MS);
    return () => clearTimeout(timer);
  }, [ending, step, last]);

  function play(next: Ending) {
    const still = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    setEnding(next);
    setStep(still ? scenesOf(next).length - 1 : 0);
  }

  const locked = scene.place === "contract";
  return (
    <figure className="@container/bench">
      <div className="overflow-hidden rounded-xl border border-line-strong bg-card shadow-float">
        <div className={styles.stage} data-locked={locked}>
          <span className={styles.scale} />
          <div className={styles.slider} data-place={scene.place}>
            <Bar
              amount={scene.engraved}
              caption={scene.caption}
              locked={locked}
              punches={scene.punches}
            />
          </div>
          <span className={cx(styles.jaw, styles.upper)} />
          <span className={cx(styles.jaw, styles.lower)} />
          <div className={styles.places} aria-hidden>
            <span data-current={scene.place === "client"}>You</span>
            <span data-current={locked}>Contract</span>
            <span data-current={scene.place === "agent"}>Agent</span>
          </div>
        </div>

        <div
          role="group"
          aria-label="Choose what happens next"
          className="grid gap-px border-y border-line bg-line @lg/bench:grid-cols-3"
        >
          {ENDINGS.map(({ id, label }) => (
            <button
              key={id}
              type="button"
              aria-pressed={ending === id}
              onClick={() => play(id)}
              className={cx(
                "h-12 px-4 text-sm font-medium transition-colors focus-visible:-outline-offset-4",
                ending === id
                  ? "bg-ink text-white focus-visible:outline-white"
                  : "bg-card text-ink hover:bg-page",
              )}
            >
              {label}
            </button>
          ))}
        </div>

        <div className="grid @lg/bench:grid-cols-[1fr_auto]">
          <ol aria-live="polite" className="min-h-64 space-y-2 p-5 text-sm">
            {scenes.slice(0, step + 1).map(({ text }, index) => (
              <li
                key={`${ending}-${index}`}
                className={cx(
                  "enter grid grid-cols-[1rem_1fr] gap-2 transition-colors",
                  index === step ? "text-ink" : "text-faint",
                )}
              >
                <span aria-hidden className="font-mono text-xs leading-5">
                  {index + 1}
                </span>
                {text}
              </li>
            ))}
            {!ending && <li className="ps-6 text-faint">Now choose what happens next.</li>}
          </ol>
          <dl className="border-t border-line p-5 text-sm @lg/bench:min-w-52 @lg/bench:border-s @lg/bench:border-t-0">
            {PARTIES.map(([party, name]) => (
              <div key={party} className="flex justify-between gap-6 py-1">
                <dt className="text-soft">{name}</dt>
                <dd
                  className={cx(
                    "font-mono tabular-nums transition-colors",
                    party === "contract" && scene.balances.contract > 0n && "text-brass",
                    scene.balances[party] === 0n && "text-faint",
                  )}
                >
                  {signed(scene.balances[party])}
                </dd>
              </div>
            ))}
          </dl>
        </div>
      </div>
      <figcaption className="mt-3 text-xs text-faint">
        A simulation of the contract rules, in test USDC with three verifiers. Nothing is sent.
      </figcaption>
    </figure>
  );
}

function signed(amount: bigint): string {
  return amount > 0n ? `+${formatUsdc(amount)}` : formatUsdc(amount);
}
