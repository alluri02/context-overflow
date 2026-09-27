export function resolveReservationState(
  capturedAt: string,
  now: string,
  holdSeconds: number,
): "active" | "expired" {
  const captured = Date.parse(capturedAt);
  const current = Date.parse(now);
  const elapsedMs = current - captured;
  if (elapsedMs > holdSeconds * 1_000) return "expired";
  return "active";
}

export function assertCapturedClock(capturedAt: string, now: string): void {
  const skewMs = Date.parse(now) - Date.parse(capturedAt);
  if (skewMs > 1_000) {
    throw new Error(`[ERR_CLOCK_SKEW]: reservation clock exceeds captured time by ${skewMs}ms`);
  }
}
