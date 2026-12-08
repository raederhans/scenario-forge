import { ColorManager } from "../color_manager.js";

function clampUnit(value, fallback = 0.5) {
  const numericValue = Number(value);
  return Math.min(1, Math.max(0, Number.isFinite(numericValue) ? numericValue : fallback));
}

export function getTransportOverviewPrimaryColor(value, fallback = "#1d4ed8") {
  return ColorManager.normalizeHexColor(String(value || "").trim()) || fallback;
}

export function buildTransportFacilityVisualStyle(primaryColor, visualStrength, fallback = "#1d4ed8") {
  const resolvedPrimaryColor = getTransportOverviewPrimaryColor(primaryColor, fallback);
  const strength = clampUnit(visualStrength, 0.56);
  const luminance = ColorManager.getHexRelativeLuminance(resolvedPrimaryColor);
  const strokeTarget = Number.isFinite(luminance) && luminance < 0.4 ? "#f8fbff" : "#ffffff";
  const labelTarget = Number.isFinite(luminance) && luminance < 0.56 ? "#f8fafc" : "#0f172a";
  return {
    fillStyle: resolvedPrimaryColor,
    strokeStyle: ColorManager.mixHexColors(resolvedPrimaryColor, strokeTarget, 0.72) || strokeTarget,
    labelColor: ColorManager.mixHexColors(resolvedPrimaryColor, labelTarget, Number.isFinite(luminance) && luminance < 0.56 ? 0.48 : 0.78) || labelTarget,
    highlightStroke: ColorManager.mixHexColors(resolvedPrimaryColor, "#ffffff", 0.82) || "#ffffff",
    radiusScale: 0.95 + (strength * 0.62),
    strokeScale: 0.9 + (strength * 0.35),
    hoverScale: 1.12 + (strength * 0.12),
  };
}

export function getTransportOverviewAirportVisualStyle(primaryColor, visualStrength) {
  return buildTransportFacilityVisualStyle(primaryColor, visualStrength, "#1d4ed8");
}

export function getTransportOverviewPortVisualStyle(primaryColor, visualStrength) {
  return buildTransportFacilityVisualStyle(primaryColor, visualStrength, "#b45309");
}
