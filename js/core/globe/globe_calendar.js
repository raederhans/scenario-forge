const MILLIS = 86400000;

// Keep the year of the bookmark fixed. A seasonal preview must not change
// scenario eligibility, city styles, reservoir construction dates or history.
export function globeCalendar(date) {
  const start = new Date(date);
  start.setUTCMonth(0, 1);
  start.setUTCHours(0, 0, 0, 0);
  const end = new Date(start);
  end.setUTCFullYear(start.getUTCFullYear() + 1);
  const daysInYear = (end - start) / MILLIS;
  const yearDay = 1 + Math.floor((date - start) / MILLIS);
  return { yearStart: +start, daysInYear, yearDay };
}

export function previewDate(settings, now = new Date()) {
  return settings.mode === "utc" ? now : new Date(settings.yearStart + (Math.floor(settings.yearDay) - 1) * MILLIS);
}

// A warm maximum in early August. Snow, sea ice and inland ice use
// different lags relative to this angle in the fragment shader.
export function seasonalPhase(calendar, target = new Float32Array(2)) {
  const angle = (calendar.yearDay - (calendar.daysInYear - 152)) * (2 * Math.PI / calendar.daysInYear);
  target[0] = Math.cos(angle);
  target[1] = Math.sin(angle);
  return target;
}

// The renderer uses Earth-fixed axes. As Earth turns eastward, inertial
// sources such as the sun move westward in these coordinates.
export function inertialSun([x, y, z], degrees) {
  const angle = degrees * Math.PI / 180;
  return [x * Math.cos(angle) - z * Math.sin(angle), y, z * Math.cos(angle) + x * Math.sin(angle)];
}
