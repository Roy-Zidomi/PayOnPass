import { formatUsdc } from "@payonpass/shared";
import type { CSSProperties } from "react";

import type { Punch as Face } from "@/lib/job";

import styles from "./bar.module.css";
import { FACE_TEXT, OCTAGON } from "./punch";

const LETTER: Partial<Record<Face, string>> = { pass: "P", fail: "F", void: "\u2013" };

/** The money of a job as a bar of metal, with one punch mark per verifier. */
export function Bar({
  amount,
  caption,
  locked,
  punches,
}: {
  amount: bigint;
  caption: string;
  locked: boolean;
  punches: readonly Face[];
}) {
  const votes = punches.map((face) => FACE_TEXT[face]).join(", ");
  const label = `${formatUsdc(amount)} USDC, ${caption}`;
  return (
    <div
      className={styles.bar}
      data-locked={locked}
      role="img"
      aria-label={votes ? `${label}. Verifiers: ${votes}` : label}
    >
      <span className={`${styles.metal} ${styles.steel}`} />
      <span className={`${styles.metal} ${styles.brass}`} />
      <div className={styles.face}>
        <div>
          <p className={styles.amount}>
            {formatUsdc(amount)} <span className={styles.unit}>USDC</span>
          </p>
          <p className={styles.caption}>{caption}</p>
        </div>
        {punches.length > 0 && (
          <div className={styles.punches}>
            {punches.map((face, seat) => (
              <Struck key={seat} face={face} delay={seat * 160} />
            ))}
          </div>
        )}
      </div>
    </div>
  );
}

function Struck({ face, delay }: { face: Face; delay: number }) {
  return (
    <svg
      viewBox="0 0 40 40"
      className={styles.punch}
      data-face={face}
      style={{ "--delay": `${delay}ms` } as CSSProperties}
    >
      <path d={OCTAGON} className={styles.guide} />
      <g className={styles.strike}>
        <path d={OCTAGON} className={styles.well} />
        <text x="20" y="28.6" className={styles.shine}>
          {LETTER[face]}
        </text>
        <text x="20" y="27.5" className={styles.letter}>
          {LETTER[face]}
        </text>
      </g>
      <path d={OCTAGON} className={styles.cap} />
    </svg>
  );
}
