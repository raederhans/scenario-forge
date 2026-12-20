import { lookupScenarioDistrict } from "../../core/scenario/scenario_districts.js";
import { getOriginalParcel, getQuickFillGeography, getQuickFillHierarchy, getQuickFillHierarchyIndex, getQuickFillLevels, normalizeQuickFillScope } from "../../core/quick_fill_hierarchy.js";
import { t } from "../../core/i18n.js";
import { getCountryCode } from "../../core/feature_identity.js";

const ZH = {
  Province: "省级", Region: "大区", Department: "省（département）", State: "州",
  "Province / territory": "省／地区", "State / union territory": "邦／联邦属地",
  "Federal subject": "联邦主体", Voivodeship: "省", Oblast: "州", Prefecture: "都道府县",
  "Prefecture / city": "地级／直辖市", "State / territory": "州／领地",
  "Region / constituent country": "大区／构成国", "Statistical region (NUTS 2)": "统计区（NUTS 2）",
  "Geographic region (Natural Earth)": "地理分区（Natural Earth）",
};

export function getQuickFillUiCountry(state) {
  const selected = String(state.selectedInspectorCountryCode || state.inspectorHighlightCountryCode || "").trim().toUpperCase().replace(/[^A-Z0-9]/g, "");
  const hit = state.devSelectedHit?.targetType === "land" ? state.devSelectedHit : null;
  const feature = hit?.id ? state.landIndex?.get(hit.id) : null;
  const geographical = feature ? getQuickFillGeography(state, hit.id, getCountryCode(feature)) : "";
  if (state.activeScenarioId && geographical) return geographical;
  return selected || geographical;
}

export function getQuickFillLevelModel(state) {
  const zh = String(state.currentLanguage || "en").startsWith("zh");
  const countryCode = getQuickFillUiCountry(state);
  const hierarchy = getQuickFillHierarchy(state);
  const hierarchyIndex = getQuickFillHierarchyIndex(hierarchy);
  const country = hierarchyIndex.countries.get(countryCode);
  const levels = getQuickFillLevels(hierarchy, countryCode);
  const selectedId = state.devSelectedHit?.targetType === "land" ? state.devSelectedHit.id : "";
  const district = selectedId && lookupScenarioDistrict(state, selectedId, countryCode)?.district;
  const districtName = district && ((zh && district.name_zh) || district.name_en || district.name_zh);
  const parentLabel = districtName
    ? (zh ? "剧本大区 · " : "Scenario district · ") + districtName
    : (hierarchyIndex.unavailableParentIds.has(selectedId) || (country?.noParent && country.countryFallback === false))
      && !getOriginalParcel(state, selectedId)
      ? (zh ? "当前无经核实的上级分区" : "No reviewed upper region")
      : (zh ? "默认上级" : "Default parent");
  const options = [{ value: "parent", label: parentLabel }];
  for (const level of levels) {
    let label = zh ? level.labelZh || ZH[level.label] || level.label : level.label;
    if (level.status === "partial") label += zh ? "（部分覆盖）" : " (partial coverage)";
    options.push({ value: `level:${level.id}`, label, status: level.status });
  }
  if (selectedId && getOriginalParcel(state, selectedId)) {
    options.push({ value: "level:original", label: t("Original parcel", "ui") });
  }
  options.push({ value: "country", label: state.activeScenarioId && state.mapSemanticMode !== "blank" ? (zh ? "当前剧本国家" : "Current scenario owner") : (zh ? "全国" : "Country") });
  options.push({ value: "color", label: t("Connected parcels of the same color", "ui") });
  const selected = normalizeQuickFillScope(state.batchFillScope);
  if (!options.some((option) => option.value === selected)) {
    options.push({ value: selected, label: zh ? "此层级在当前区域不可用" : "Selected level is unavailable here", disabled: true });
  }
  return { countryCode, selected, options, explicitLevel: selected === "color" || selected.startsWith("level:"),
    hint: zh ? "单击填一块，双击按所选层级填色。" : "Click to paint one parcel. Double-click to paint the selected level.",
    note: zh ? "地理分组可能与历史行政区不同。" : "Geographic groups may differ from historical boundaries.",
  };
}

export function getNextQuickFillLevel(state) {
  const model = getQuickFillLevelModel(state);
  const levels = model.options.filter(option => !option.disabled);
  const current = levels.findIndex(option => option.value === model.selected);
  return levels[(current + 1) % levels.length];
}

export function createQuickFillLevelControls({ state, container, onChange }) {
  let select = null;
  let signature = "";
  function refresh() {
    const model = getQuickFillLevelModel(state);
    const document = container?.ownerDocument;
    if (!container || typeof document?.createElement !== "function") return model;
    if (!select) {
      select = document.createElement("select");
      select.id = "quickFillLevelSelect";
      select.className = "quick-fill-level-select";
      select.addEventListener("change", () => onChange(normalizeQuickFillScope(select.value)));
      container.appendChild(select);
    }
    select.setAttribute("aria-label", String(state.currentLanguage || "en").startsWith("zh") ? "快速填色层级" : "Quick fill level");
    const nextSignature = JSON.stringify(model.options);
    if (signature !== nextSignature) {
      select.replaceChildren();
      for (const option of model.options) {
        const node = document.createElement("option");
        node.value = option.value;
        node.textContent = option.label;
        node.disabled = !!option.disabled;
        select.appendChild(node);
      }
      signature = nextSignature;
    }
    select.value = model.selected;
    return model;
  }
  return Object.freeze({ refresh });
}
