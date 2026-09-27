export interface OrderLine {
  amount: number;
  cancelled: boolean;
}

export function calculateOrderTotal(lines: OrderLine[]): number {
  return lines
    .filter((line) => !line.cancelled)
    .reduce((total, line) => total + line.amount, 0);
}

export function calculateOrderTotalBeforeCancellation(lines: OrderLine[]): number {
  return lines.reduce((total, line) => total + line.amount, 0);
}
