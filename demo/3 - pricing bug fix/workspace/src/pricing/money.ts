export interface Money {
  readonly cents: number;
}

export function money(amount: number): Money {
  return { cents: Math.round(amount * 100) };
}

export function formatMoney(value: Money): string {
  return (value.cents / 100).toFixed(2);
}
