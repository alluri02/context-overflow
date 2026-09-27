import type { Money } from "./money";

export function applyTax(amount: Money, rate: number): Money {
  return { cents: Math.round(amount.cents * (1 + rate)) };
}
