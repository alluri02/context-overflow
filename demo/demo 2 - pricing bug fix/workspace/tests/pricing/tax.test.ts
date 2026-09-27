import { expect, test } from "vitest";
import { money } from "../../src/pricing/money";
import { applyTax } from "../../src/pricing/tax";

test("applies sales tax", () => {
  expect(applyTax(money(100), 0.08).cents).toBe(10800);
});