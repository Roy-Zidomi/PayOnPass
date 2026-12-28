import type { Punch as Face } from "@/lib/job";

/** Outline of every punch mark, in a box of 40 by 40. */
export const OCTAGON = "M12.5 2h15L38 12.5v15L27.5 38h-15L2 27.5v-15z";

export const FACE_TEXT: Record<Face, string> = {
  waiting: "no vote yet",
  sealed: "vote locked",
  pass: "pass",
  fail: "fail",
  void: "no verdict",
};

const INK: Record<Face, string> = {
  waiting: "text-faint",
  sealed: "text-ink",
  pass: "text-pass",
  fail: "text-fail",
  void: "text-faint",
};

/**
 * The mark of the market. A vote leaves a blank mark when it is locked, and a letter when it is opened. Give it a
 * label when no text next to it says the same.
 */
export function Punch({ face, size = 24, label }: { face: Face; size?: number; label?: string }) {
  const struck = face === "pass" || face === "fail";
  return (
    <svg
      viewBox="0 0 40 40"
      width={size}
      height={size}
      className={`shrink-0 ${INK[face]}`}
      {...(label ? { role: "img", "aria-label": label } : { "aria-hidden": true })}
    >
      <path
        d={OCTAGON}
        fill={struck ? "currentColor" : "none"}
        stroke="currentColor"
        strokeWidth={48 / size}
        strokeDasharray={face === "waiting" ? "5 4" : undefined}
      />
      {struck && (
        <text
          x="20"
          y="27.5"
          textAnchor="middle"
          className="fill-white font-mono text-[21px] font-medium"
        >
          {face === "pass" ? "P" : "F"}
        </text>
      )}
      {face === "void" && <path d="M13 20h14" stroke="currentColor" strokeWidth={48 / size} />}
    </svg>
  );
}
