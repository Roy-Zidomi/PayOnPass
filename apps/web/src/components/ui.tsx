import { CircleAlert, LoaderCircle } from "lucide-react";
import type { Route } from "next";
import Link from "next/link";
import type { ComponentProps, ReactNode } from "react";

import { ApiUnreachable } from "@/lib/api";
import { cx } from "@/lib/cx";
import { explain } from "@/lib/explain";

type Look = "primary" | "secondary" | "quiet";
type Size = "sm" | "md" | "lg";

const LOOKS: Record<Look, string> = {
  primary: "bg-ink text-white hover:bg-[#2b343b] disabled:bg-ink/40",
  secondary: "border border-line-strong bg-card text-ink hover:bg-page disabled:text-ink/40",
  quiet: "text-soft hover:bg-well hover:text-ink disabled:text-ink/40",
};
const SIZES: Record<Size, string> = {
  sm: "h-9 px-3 text-sm",
  md: "h-10 px-4 text-sm",
  lg: "h-12 px-5 text-base",
};

function buttonClass(look: Look, size: Size, extra?: string): string {
  return cx(
    "inline-flex shrink-0 items-center justify-center gap-2 rounded-lg font-medium whitespace-nowrap",
    "transition-[background-color,color,transform] active:scale-[0.98] disabled:cursor-not-allowed disabled:active:scale-100",
    LOOKS[look],
    SIZES[size],
    extra,
  );
}

export function Button({
  look = "primary",
  size = "md",
  busy = false,
  disabled,
  className,
  children,
  ...props
}: ComponentProps<"button"> & { look?: Look; size?: Size; busy?: boolean }) {
  return (
    <button
      type="button"
      {...props}
      disabled={disabled || busy}
      aria-busy={busy || undefined}
      className={buttonClass(look, size, className)}
    >
      {busy && <Spinner />}
      {children}
    </button>
  );
}

export function ButtonLink<T extends string>({
  look = "primary",
  size = "md",
  className,
  ...props
}: {
  href: Route<T>;
  look?: Look;
  size?: Size;
  className?: string;
  children: ReactNode;
}) {
  return <Link {...props} className={buttonClass(look, size, className)} />;
}

/** Only for work that is going on right now. */
export function Spinner() {
  return <LoaderCircle aria-hidden size={16} strokeWidth={1.5} className="shrink-0 animate-spin" />;
}

export function Card({ className, ...props }: ComponentProps<"section">) {
  return <section {...props} className={cx("rounded-xl border border-line bg-card", className)} />;
}

export function TextLink({ className, children, ...props }: ComponentProps<"a">) {
  return (
    <a
      {...props}
      className={cx(
        "underline decoration-line-strong underline-offset-4 transition-colors hover:decoration-ink",
        className,
      )}
    >
      {children}
    </a>
  );
}

/** Something the reader has to know before going on. */
export function Notice({
  tone = "plain",
  children,
  className,
}: {
  tone?: "plain" | "problem";
  children: ReactNode;
  className?: string;
}) {
  return (
    <div
      role={tone === "problem" ? "alert" : undefined}
      className={cx(
        "flex gap-2.5 rounded-lg px-3.5 py-3 text-sm",
        tone === "problem" ? "bg-fail-wash text-fail" : "bg-well text-soft",
        className,
      )}
    >
      <CircleAlert aria-hidden size={16} strokeWidth={1.5} className="mt-0.5 shrink-0" />
      <div className="min-w-0">{children}</div>
    </div>
  );
}

export function Problem({ error, className }: { error: unknown; className?: string }) {
  return error ? (
    <Notice tone="problem" {...(className ? { className } : {})}>
      {explain(error)}
    </Notice>
  ) : null;
}

/** Shown in place of content that could not be loaded. */
export function LoadProblem({ error, retry }: { error: unknown; retry: () => void }) {
  return (
    <div className="flex flex-col items-start gap-4 rounded-xl border border-line bg-card p-6 text-sm">
      <div className="space-y-1">
        <p className="font-medium">{explain(error)}</p>
        {error instanceof ApiUnreachable && (
          <p className="text-soft">
            Money in a job does not depend on them. After its deadline, anyone can send the refund
            to the contract directly.
          </p>
        )}
      </div>
      <Button look="secondary" size="sm" onClick={retry}>
        Try again
      </Button>
    </div>
  );
}

/** A quiet stand-in while something loads. */
export function Placeholder({ className }: { className?: string }) {
  return <div aria-hidden className={cx("rounded-lg bg-well", className)} />;
}

export function PageHead({
  title,
  children,
  action,
}: {
  title: string;
  children?: ReactNode;
  action?: ReactNode;
}) {
  return (
    <header className="flex flex-wrap items-end justify-between gap-x-8 gap-y-4 pt-10 pb-8 sm:pt-14">
      <div className="max-w-2xl space-y-2">
        <h1 className="text-2xl sm:text-3xl">{title}</h1>
        {children && <p className="text-soft">{children}</p>}
      </div>
      {action}
    </header>
  );
}
