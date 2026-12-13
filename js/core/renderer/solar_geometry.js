export function getUtcDayOfYear(date) {
  const yearStart = Date.UTC(date.getUTCFullYear(), 0, 1);
  const todayUtc = Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate());
  return Math.max(1, Math.floor((todayUtc - yearStart) / 86_400_000) + 1);
}

export function getSolarDeclinationRadians(date, utcMinutes) {
  const dayOfYear = getUtcDayOfYear(date);
  const gamma = (2 * Math.PI / 365) * (dayOfYear - 1 + ((utcMinutes / 60) - 12) / 24);
  return (
    0.006918
    - 0.399912 * Math.cos(gamma)
    + 0.070257 * Math.sin(gamma)
    - 0.006758 * Math.cos(2 * gamma)
    + 0.000907 * Math.sin(2 * gamma)
    - 0.002697 * Math.cos(3 * gamma)
    + 0.00148 * Math.sin(3 * gamma)
  );
}

export function subsolarLongitudeAt(utcMinutes) {
  return 180 - utcMinutes / 4;
}
