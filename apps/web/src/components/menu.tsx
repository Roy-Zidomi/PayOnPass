"use client";

import { type ReactNode, useEffect, useRef } from "react";

import { cx } from "@/lib/cx";

/** A panel under a button. Closes after a choice, on Escape and on a click somewhere else. */
export function Menu({
  button,
  buttonClassName,
  label,
  className,
  children,
}: {
  button: ReactNode;
  buttonClassName: string;
  label: string;
  className?: string;
  children: ReactNode;
}) {
  const details = useRef<HTMLDetailsElement>(null);

  useEffect(() => {
    const close = () => details.current?.removeAttribute("open");
    const onClick = ({ target }: MouseEvent) => {
      if (!details.current?.contains(target as Node)) close();
    };
    const onKey = ({ key }: KeyboardEvent) => {
      if (key !== "Escape" || !details.current?.open) return;
      close();
      details.current.querySelector("summary")?.focus();
    };
    document.addEventListener("click", onClick);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("click", onClick);
      document.removeEventListener("keydown", onKey);
    };
  }, []);

  return (
    <details ref={details} className="group relative">
      <summary aria-label={label} className={buttonClassName}>
        {button}
      </summary>
      <div
        onClick={({ target }) => {
          if ((target as Element).closest("a, button")) details.current?.removeAttribute("open");
        }}
        className={cx(
          "enter absolute end-0 top-full z-20 mt-2 rounded-xl border border-line bg-card p-2 shadow-float",
          className,
        )}
      >
        {children}
      </div>
    </details>
  );
}
