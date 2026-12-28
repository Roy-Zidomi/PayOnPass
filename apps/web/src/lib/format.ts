const MINUTE = 60;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

/** `7980` becomes `2 h 13 min`. Two units at most, the smaller one only when it is not zero. */
export function formatDuration(seconds: number): string {
  const total = Math.max(0, Math.round(seconds));
  if (total < MINUTE) return `${total} s`;
  const units: [number, string][] = [
    [DAY, total < 2 * DAY ? "day" : "days"],
    [HOUR, "h"],
    [MINUTE, "min"],
  ];
  const first = units.findIndex(([size]) => total >= size);
  return units
    .slice(first, first + 2)
    .map(([size, name], index) => {
      const count = Math.floor(index === 0 ? total / size : (total % units[first]![0]) / size);
      return count === 0 ? null : `${count} ${name}`;
    })
    .filter((part) => part !== null)
    .join(" ");
}

const MOMENT = new Intl.DateTimeFormat("en-GB", {
  day: "numeric",
  month: "short",
  hour: "2-digit",
  minute: "2-digit",
});

/** `28 Dec, 14:05` in the time zone of the visitor. */
export function formatMoment(unixSeconds: number): string {
  return MOMENT.format(unixSeconds * 1000);
}

/** `0x7099…79c8` */
export function shortHex(value: string): string {
  return value.length <= 12 ? value : `${value.slice(0, 6)}\u2026${value.slice(-4)}`;
}

export function plural(count: number, one: string, many = `${one}s`): string {
  return `${count} ${count === 1 ? one : many}`;
}

/** US dollars of a run, for example `$0.0123`. The amount has nine decimals, which nobody wants to read. */
export function formatDollars(amount: string): string {
  const value = Number(amount);
  if (value === 0) return "$0.00";
  return value < 0.0001 ? "less than $0.0001" : `$${value.toFixed(value < 1 ? 4 : 2)}`;
}
