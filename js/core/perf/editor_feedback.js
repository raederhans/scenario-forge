// User Timing entries are exposed in DevTools and to the browser probe.
// Retain only a bounded tail per operation, never store IDs of individual parcels.
const counts = new Map();
export function startEditorTiming(operation, details = {}) {
  const clock = globalThis.performance;
  if (!clock?.measure || !clock?.now) return () => {};
  const name = "scenario-forge:" + operation;
  const start = clock.now();
  return (extra = {}, afterPaint = false) => {
    const end = clock.now();
    const record = () => {
      try {
        if ((counts.get(name) || 0) >= 128) {
          clock.clearMeasures(name);
          counts.delete(name);
        }
        clock.measure(name, { start, end: clock.now(), detail: {
          ...details, ...extra, workMs: end - start,
        } });
        counts.set(name, (counts.get(name) || 0) + 1);
      } catch { /* Diagnostics must not affect the edit. */ }
    };
    if (afterPaint && globalThis.requestAnimationFrame) {
      // A paint opportunity, not a guarantee of physical display.
      requestAnimationFrame(() => setTimeout(record, 0));
    } else record();
  };
}
