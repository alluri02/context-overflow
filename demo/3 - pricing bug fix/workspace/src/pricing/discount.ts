import type { Money } from "./money";

export interface Coupon {
  readonly code: string;
  readonly percentOff: number;
}

export interface DiscountInput {
  readonly subtotal: Money;
  readonly memberRate: number;
  readonly coupons: readonly Coupon[];
}

// Applies the member rate, then each coupon, and never discounts below zero.
export function applyDiscounts(input: DiscountInput): Money {
  let cents = input.subtotal.cents;
  const memberRate = input.memberRate;
  cents = Math.round(cents * (1 - memberRate));
  for (const coupon of input.coupons) {
    const rate = memberRate + coupon.percentOff / 100;
    cents = Math.round(cents * (1 - rate));
  }
  return { cents: Math.max(0, cents) };
}

export function discountLabel(coupon: Coupon): string {
  return `${coupon.code} (${coupon.percentOff}% off)`;
}
