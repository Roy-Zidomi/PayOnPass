/** A stay from check-in to check-out. Both are ISO dates, and the guest leaves on the last one. */
export interface Stay {
  from: string;
  to: string;
}

export function overlaps(a: Stay, b: Stay): boolean {
  return a.from <= b.to && b.from <= a.to;
}

/** Adds a stay to a sorted calendar, or throws if the room is taken. */
export function book(calendar: Stay[], stay: Stay): Stay[] {
  if (stay.from >= stay.to) throw new RangeError("check-out must be after check-in");
  const clash = calendar.find((other) => overlaps(other, stay));
  if (clash) throw new Error(`taken from ${clash.from} to ${clash.to}`);
  return [...calendar, stay];
}
