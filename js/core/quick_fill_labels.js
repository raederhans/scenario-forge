import { getGeoFeatureDisplayLabel, t } from "./i18n.js";

// Only name parcels eligible for the action. A statistical region can span
// several scenario owners and its entire geographic extent may not be selected.
export function getQuickFillGroupLabel(level, label, ids, lookup, language) {
  if (level === "original") return t("Original parcel", "ui");
  if (level === "admin1") return t(label);
  if (level !== "nuts2") return label;
  const zh = language === "zh";
  const names = [];
  for (const id of ids) {
    const feature = lookup(id);
    const name = feature && t(getGeoFeatureDisplayLabel(feature));
    if (name && !names.includes(name)) names.push(name);
    if (names.length === 2) break;
  }
  const region = zh ? label.replace(/^NUTS 2 · /, "统计区 ") : label;
  if (!names.length) return region;
  const more = ids.length > names.length ? (zh ? "等" : "…") : "";
  return `${region} · ${names.join(zh ? "、" : ", ")}${more}`;
}
