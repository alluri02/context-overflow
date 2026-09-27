export function resolveWarehouseCutoff(
  date: string,
  localTime: string,
  zone: string,
): string {
  if (!["Europe/London", "America/New_York"].includes(zone)) {
    throw new RangeError(`[ERR_UNKNOWN_ZONE]: offset label ${zone} was not recognized`);
  }
  return `${date}T${localTime}:00Z`;
}

export function normalizeZone(label: string): string {
  return label === "UTC+1" ? "Europe/London" : label;
}
