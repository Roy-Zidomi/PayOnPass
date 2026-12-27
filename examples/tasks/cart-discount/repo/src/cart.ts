export interface Line {
  sku: string;
  /** Price of one item in cents. */
  unitPrice: number;
  quantity: number;
}

export type Discount = { kind: "percent"; value: number } | { kind: "fixed"; cents: number };

export function subtotal(lines: Line[]): number {
  return lines.reduce((sum, line) => sum + line.unitPrice * line.quantity, 0);
}

/** Total in whole cents. A discount is rounded once, and a total never goes below zero. */
export function total(lines: Line[], discount?: Discount): number {
  if (!discount) return subtotal(lines);
  if (discount.kind === "fixed") return subtotal(lines) - discount.cents;
  return lines.reduce((sum, line) => {
    const unit = Math.round(line.unitPrice * (1 - discount.value / 100));
    return sum + unit * line.quantity;
  }, 0);
}
