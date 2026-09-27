import { expect, test } from "vitest";
import { applyDiscounts } from "../../src/pricing/discount";
import { money } from "../../src/pricing/money";

test("member rate alone", () => {
  expect(applyDiscounts({ subtotal: money(100), memberRate: 0.1, coupons: [] }).cents).toBe(9000);
});

test("stacked coupon applies only its own rate", () => {
  const result = applyDiscounts({ subtotal: money(100), memberRate: 0.1, coupons: [{ code: "SPRING5", percentOff: 5 }] });
  expect(result.cents).toBe(8550);
});

test("member rate with two coupons compounds in order", () => {
  const result = applyDiscounts({
    subtotal: money(100),
    memberRate: 0.1,
    coupons: [{ code: "SPRING5", percentOff: 5 }, { code: "LOYAL10", percentOff: 10 }],
  });
  expect(result.cents).toBe(7695);
});

test("two coupons without a member rate", () => {
  const result = applyDiscounts({
    subtotal: money(200),
    memberRate: 0,
    coupons: [{ code: "SPRING5", percentOff: 5 }, { code: "LOYAL10", percentOff: 10 }],
  });
  expect(result.cents).toBe(17100);
});
