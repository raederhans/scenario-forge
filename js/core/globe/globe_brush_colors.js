import { normalizeHexColor } from "../color_hex_utils.js";
import { getCountryCode, getFeatureId } from "../feature_identity.js";
import { getMapDataBoundary } from "../map_data_boundary.js";
import { BLANK_OWNERLESS_FEATURE_FILL_COLOR } from "../renderer/color_resolution_strategy.js";
import { state } from "../state.js";

const { reference } = getMapDataBoundary(state);

function readColor(palette, key) {
  return palette && key && Object.hasOwn(palette, key) ? normalizeHexColor(palette[key]) : null;
}

// Look up project paint rather than sampling pixels. The texture can still
// depict an earlier stroke, and lighting and thematic colors are display only.
export function getGlobeParcelColor(entry, { reset = false } = {}) {
  if (!entry || entry.selectable === false) return null;
  const id = entry.id || getFeatureId(entry.feature);
  if (!id) return null;
  if (!reset) {
    const override = readColor(state.visualOverrides, id);
    if (override) return override;
  }

  const blank = state.mapSemanticMode === "blank";
  const group = entry.paintGroupCode ?? (reference.getBaseGroupCode(entry.feature || id)
    || (blank ? "" : getCountryCode(entry.feature)));
  return readColor(state.sovereignBaseColors, group)
    || (blank ? BLANK_OWNERLESS_FEATURE_FILL_COLOR : normalizeHexColor(entry.landFallback) || "#f0f0f0");
}
