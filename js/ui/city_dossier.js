import { getCityOverrideId } from "../core/city_name_overrides.js";
import { isRenamedPlace } from "../core/renderer/modern_place_name.js";
import { getOwnershipDisplayName } from "../core/i18n.js";
import { state } from "../core/state.js";
import { subscribeChanges } from "../core/state/changes.js";
import { on, off, STATE_BUS_EVENTS } from "../core/state/index.js";
import { setUiIcon } from "./components/ui_icons.js";
import { getCityNote } from "./city_notes.js";
import { applyDialogContract, captureFocusOrigin, focusSurface, getActiveModal, restoreFocusOrigin, trapSurfaceTab } from "./ui_contract.js";

const populationSources = {
  geonames: "GeoNames",
  natural_earth: "Natural Earth",
  merged: "GeoNames / Natural Earth",
};

let activeDossier = null;

export function buildCityDossierModel({
  feature, scenarioId, language, name, scenarioName: openingName, countryCode = "", countryName = "",
  parcelId = "", parcelName = "", canLocateParcel = false, coordinates, isCapital,
}) {
  const props = feature?.properties || {};
  const lang = language === "zh" ? "zh" : "en";
  const tr = (zh, en) => lang === "zh" ? zh : en;
  const rows = [];
  const addRow = (label, value) => { if (value) rows.push({ label, value: String(value) }); };
  const textIn = value => String(value?.[lang] || value?.en || value?.zh || "").trim();
  const scenarioName = openingName || textIn(props.__city_display_name_override);
  const modernName = textIn(props.__city_base_display_name);
  if (scenarioName && scenarioName !== name) {
    addRow(tr("剧本地名", "Scenario name"), scenarioName);
  }
  if (modernName !== name && modernName !== scenarioName
    && isRenamedPlace(props.__city_display_name_override?.en, props.__city_base_display_name?.en)) {
    addRow(tr("现代地名", "Modern name"), modernName);
  }
  addRow(tr("当前国家或政权", "Current country or government"), countryName
    || tr("无已知归属", "No known owner"));
  // Only localize a parcel named for this city. A capital can be hosted by a
  // differently named administrative region, or have a project-only rename.
  const baseEn = props.__city_base_display_name?.en || props.__city_locale?.en || props.name_en;
  const baseZh = props.__city_base_display_name?.zh || props.__city_locale?.zh || props.name_zh;
  const sameCity = lang === "zh" && baseEn && baseZh && parcelName === `${baseEn} · City`;
  addRow(tr("所属地块", "Host parcel"), sameCity ? `${baseZh} · 市区` : parcelName || parcelId);
  if (isCapital) addRow(tr("地位", "Role"), tr("首都", "Capital"));
  // The base world city layer describes modern settlements. Its administrative
  // capital classification alone does not establish the same role in 1919/1936.
  else if ((!scenarioId || scenarioId === "modern_world") && props.__city_is_admin_capital) {
    addRow(tr("地位", "Role"), tr("行政中心", "Administrative centre"));
  }
  const victoryPoints = Number(props.__city_scenario_victory_points);
  if (Number.isFinite(victoryPoints) && victoryPoints > 0) {
    addRow(tr("剧本胜利点", "Scenario victory points"), victoryPoints);
  }
  if (Array.isArray(coordinates) && coordinates.length === 2 && coordinates.every(Number.isFinite)) {
    const [lon, lat] = coordinates;
    addRow(tr("坐标", "Coordinates"), `${Math.abs(lat).toFixed(2)}° ${lat < 0 ? "S" : "N"} · ${Math.abs(lon).toFixed(2)}° ${lon < 0 ? "W" : "E"}`);
  }
  const population = Number(props.__city_population);
  const source = populationSources[props.__city_dataset_source];
  const populationIsModern = props.__city_source === "world_cities" && !!source;
  if ((!scenarioId || scenarioId === "modern_world") && populationIsModern && Number.isFinite(population) && population > 0) {
    const label = tr("底图人口参考", "Population reference");
    const localized = new Intl.NumberFormat(lang === "zh" ? "zh-CN" : "en").format(population);
    addRow(label, `${localized} · ${source} (${tr("统计年份未注明", "year unspecified")})`);
  }
  const cityId = getCityOverrideId(feature);
  return {
    cityId,
    title: name || scenarioName || modernName || cityId || tr("城市", "City"),
    rows,
    note: getCityNote({ scenarioId, cityId, language: lang }),
    countryCode,
    canLocateParcel,
    lang,
  };
}

function el(tagName, className, content) {
  const node = document.createElement(tagName);
  if (className) node.className = className;
  if (content) node.textContent = content;
  return node;
}

/** The map provides current city/host data, camera navigation and a live scene guard. */
export function openCityDossier({ readCity, isCurrent, locate }) {
  if (!isCurrent() || (getActiveModal() && !activeDossier)) return null;
  activeDossier?.close();
  const previousFocus = captureFocusOrigin(document);
  const overlay = el("div", "city-dossier-overlay");
  const dialog = el("section", "city-dossier");
  applyDialogContract(dialog, { labelledBy: "cityDossierTitle" });
  const header = el("header", "city-dossier-header");
  const heading = el("div", "city-dossier-heading");
  const subtitle = el("span", "city-dossier-kicker");
  const title = el("h2");
  title.id = "cityDossierTitle";
  heading.append(title, subtitle);
  const closeButton = el("button", "city-dossier-close btn-secondary");
  closeButton.type = "button";
  setUiIcon(closeButton, "close");
  header.append(heading, closeButton);
  const facts = el("dl", "city-dossier-facts");
  const note = el("p", "city-dossier-note");
  const actions = el("div", "city-dossier-actions");
  dialog.append(header, facts, note, actions);
  overlay.append(dialog);
  document.body.append(overlay);

  let language;
  function refresh() {
    const data = readCity();
    if (data.countryCode) data.countryName = getOwnershipDisplayName(data.countryCode);
    const model = buildCityDossierModel(data);
    language = model.lang;
    const tr = (zh, en) => language === "zh" ? zh : en;
    closeButton.setAttribute("aria-label", tr("关闭", "Close"));
    subtitle.textContent = tr("城市档案", "City dossier");
    title.textContent = model.title;
    dialog.dataset.cityId = model.cityId;
    facts.replaceChildren(...model.rows.flatMap(row => [
      el("dt", "", row.label),
      el("dd", "", row.value),
    ]));
    note.hidden = !model.note;
    note.textContent = model.note || "";
    actions.replaceChildren();
    if (locate) {
      const button = el("button", "btn--primary", model.canLocateParcel
        ? tr("定位地块", "Locate parcel") : tr("定位城市", "Locate city"));
      button.type = "button";
      button.addEventListener("click", () => {
        close();
        if (isCurrent()) locate();
      });
      actions.append(button);
    }
    if (model.countryCode && !model.countryCode.startsWith("color:")) {
      const button = el("button", "btn-secondary", tr("查看国家档案", "View country dossier"));
      button.type = "button";
      button.addEventListener("click", () => {
        close();
        if (!isCurrent()) return;
        void import("./country_dossier.js").then(({ openCountryDossierForCode }) => {
          if (isCurrent()) return openCountryDossierForCode(model.countryCode, { isCurrent });
        }).catch(error => console.warn("[city-dossier] Country details unavailable.", error));
      });
      actions.append(button);
    }
    actions.hidden = !actions.children.length;
  }

  const refreshContext = () => {
    if (!isCurrent()) close();
    else if (state.currentLanguage !== language) refresh();
  };
  const unsubscribe = subscribeChanges(refreshContext);
  function close() {
    if (activeDossier?.dialog !== dialog) return;
    activeDossier = null;
    unsubscribe();
    off(STATE_BUS_EVENTS.UPDATE_SCENARIO_UI, refreshContext);
    off(STATE_BUS_EVENTS.RENDER_COUNTRY_LIST, refreshContext);
    document.removeEventListener("keydown", handleKeydown, true);
    overlay.remove();
    restoreFocusOrigin(previousFocus, document.getElementById("mapContainer"));
  }
  function handleKeydown(event) {
    if (getActiveModal() !== dialog || event.defaultPrevented) return;
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      close();
    } else {
      trapSurfaceTab(event, dialog);
    }
  }
  activeDossier = { dialog, close };
  on(STATE_BUS_EVENTS.UPDATE_SCENARIO_UI, refreshContext);
  on(STATE_BUS_EVENTS.RENDER_COUNTRY_LIST, refreshContext);
  closeButton.addEventListener("click", close);
  overlay.addEventListener("click", event => { if (event.target === overlay) close(); });
  document.addEventListener("keydown", handleKeydown, true);
  refresh();
  focusSurface(dialog);
  return { close };
}
