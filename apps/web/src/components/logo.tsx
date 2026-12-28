import { OCTAGON } from "./punch";

/** The name with a punch mark, struck in ink. */
export function Logo() {
  return (
    <span className="flex items-center gap-2 text-[1.0625rem] leading-none font-semibold">
      <svg aria-hidden viewBox="0 0 40 40" className="size-6">
        <path d={OCTAGON} className="fill-ink" />
        <path
          fillRule="evenodd"
          d="M14 10h8a7 7 0 0 1 0 14h-4v7h-4zm4 4v6h4a3 3 0 0 0 0-6z"
          className="fill-page"
        />
      </svg>
      PayOnPass
    </span>
  );
}
