"use client";

import { type ReactNode, useId } from "react";

import { cx } from "@/lib/cx";

interface ControlProps {
  id: string;
  className: string;
  "aria-describedby"?: string;
  "aria-invalid"?: true;
}

/** A label with its control. The note under it is replaced by the problem, if there is one. */
export function Field({
  label,
  note,
  problem,
  children,
}: {
  label: string;
  note?: ReactNode;
  problem?: string | undefined;
  children: (props: ControlProps) => ReactNode;
}) {
  const id = useId();
  const noteId = `${id}-note`;
  const below = problem ?? note;
  return (
    <div className="space-y-2">
      <label htmlFor={id} className="block text-sm font-medium">
        {label}
      </label>
      {children({
        id,
        // 16 px on phones, because Safari zooms into anything smaller.
        className:
          "w-full rounded-lg border border-line-strong bg-card px-3 py-2 text-[1rem] transition-colors placeholder:text-faint hover:border-faint aria-invalid:border-fail sm:text-base",
        ...(below ? { "aria-describedby": noteId } : {}),
        ...(problem ? { "aria-invalid": true as const } : {}),
      })}
      {below && (
        <p id={noteId} className={cx("text-sm", problem ? "text-fail" : "text-soft")}>
          {below}
        </p>
      )}
    </div>
  );
}

/** One of several cards. The whole card is the label of a radio button. */
export function RadioCard({
  name,
  checked,
  onChoose,
  children,
}: {
  name: string;
  checked: boolean;
  onChoose: () => void;
  children: ReactNode;
}) {
  return (
    <label className="flex gap-3 rounded-lg border border-line-strong bg-card px-4 py-3 transition-colors hover:border-faint has-checked:border-ink has-checked:shadow-[inset_0_0_0_1px_var(--color-ink)] has-focus-visible:outline-2 has-focus-visible:outline-offset-2 has-focus-visible:outline-ink">
      <input
        type="radio"
        name={name}
        checked={checked}
        onChange={onChoose}
        className="mt-0.5 size-4 shrink-0 accent-ink outline-none"
      />
      <span className="min-w-0">{children}</span>
    </label>
  );
}
