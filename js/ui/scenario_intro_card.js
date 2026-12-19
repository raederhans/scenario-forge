import { state } from "../core/state.js";
import { getCountryNameOverride } from "../core/country_name_overrides.js";
import { getCountryLocateIds } from "../core/country_override_reset_command.js";
import { focusGeoBounds } from "../core/map_renderer/public.js";
import { getLocalizedScenarioCountryName } from "../core/scenario/scenario_country_display.js";
import { t, getDirectGeoLabel } from "../core/i18n.js";
import { focusLandFeatures } from "./sidebar/region_search_controller.js";
import { getActiveModal, restoreFocusOrigin } from "./ui_contract.js";
import { showToast } from "./components/toast.js";

export async function startAtlantropaTour(trigger) {
  const { projectFileBinding, activeScenarioManifest, sceneGeneration } = state;
  const current = () => state.activeScenarioId === "tno_1962" && !state.scenarioApplyInFlight
    && projectFileBinding === state.projectFileBinding && activeScenarioManifest === state.activeScenarioManifest
    && sceneGeneration === state.sceneGeneration && !getActiveModal();
  try {
    const { openAtlantropaTour } = await import("./atlantropa_tour.js");
    if (current()) openAtlantropaTour(trigger);
  } catch {
    if (current()) showToast(t("The tour could not be loaded. Please try again.", "ui"), { tone: "error" });
  }
}

async function visitPower(code, { current, trigger, hide }) {
  if (!current()) return;
  const features = getCountryLocateIds(state, code).map(id => state.landIndex.get(id));
  if (features.length) focusLandFeatures(features, focusGeoBounds);
  const { openCountryDossierForCode } = await import("./country_dossier.js");
  if (!current()) return;
  // Once the dossier is open it owns its language refresh and retry actions.
  // Hiding the introductory card should only invalidate pending visits.
  let pending = true;
  const opened = await openCountryDossierForCode(code, { trigger, isCurrent: () => !pending || current() });
  pending = false;
  if (opened) hide();
}

export function createScenarioIntroCard(container, { onPower = visitPower, onTour = startAtlantropaTour } = {}) {
  const document = container.ownerDocument;
  const card = document.createElement("section");
  card.className = "scenario-intro-card";
  card.hidden = true;
  card.setAttribute("aria-labelledby", "scenarioIntroTitle");
  container.appendChild(card);

  let request = 0;
  const origin = () => document.getElementById("lblScenario") || document.getElementById("mapContainer");
  const hide = (restore = false) => {
    request++;
    card.hidden = true;
    document.removeEventListener("keydown", onDocumentKeyDown);
    if (restore) restoreFocusOrigin(origin());
  };
  const onDocumentKeyDown = (event) => {
    if (event.key === "Escape" && !event.defaultPrevented && !getActiveModal()) {
      event.preventDefault();
      event.stopPropagation();
      hide(true);
    }
  };
  // 用户开始操作地图（卡片以外的任何点按）时自动收起，避免卡片挡住地图。
  const onContainerPointerDown = (event) => {
    if (!card.hidden && !card.contains(event.target)) hide();
  };
  container.addEventListener("pointerdown", onContainerPointerDown, true);

  const show = (presentation) => {
    const focus = card.hidden ? "close" : document.activeElement?.dataset?.introAction;
    const { activeScenarioId, projectFileBinding, sceneGeneration } = state;
    card.replaceChildren();
    const element = (tag, className, text) => {
      const node = document.createElement(tag);
      node.className = className;
      if (text !== undefined) node.textContent = text;
      return node;
    };
    const close = element("button", "scenario-intro-close", "×");
    close.type = "button";
    close.setAttribute("aria-label", t("Close scenario introduction", "ui"));
    close.dataset.introAction = "close";
    close.addEventListener("click", () => hide(true));
    const title = element("h2", "scenario-intro-title", t(presentation.title, "ui"));
    title.id = "scenarioIntroTitle";
    card.append(close, title,
      element("p", "scenario-intro-tagline", t(presentation.tagline, "ui")),
      element("p", "scenario-intro-description", t(presentation.intro, "ui")));
    if (activeScenarioId === "tno_1962") {
      const tour = element("button", "btn--secondary btn--sm scenario-intro-tour", t("Follow the Po to the new coast", "ui"));
      tour.type = "button";
      tour.dataset.introAction = "tour";
      tour.setAttribute("aria-haspopup", "dialog");
      tour.addEventListener("click", () => {
        hide();
        onTour(origin());
      });
      card.appendChild(tour);
    }
    if (presentation.powers.length) {
      const powers = element("div", "scenario-intro-powers");
      powers.appendChild(element("h3", "scenario-intro-heading", t("Major powers", "ui")));
      powers.appendChild(element("p", "scenario-intro-hint", t("Choose a power to locate it and open its dossier.", "ui")));
      presentation.powers.forEach((code) => {
        const country = state.scenarioCountriesByTag?.[code];
        const name = getCountryNameOverride(state, code) || getLocalizedScenarioCountryName(country, code, getDirectGeoLabel);
        const power = element("button", "scenario-intro-power btn--secondary btn--sm");
        power.type = "button";
        power.dataset.introAction = code;
        power.disabled = !country || !!state.scenarioApplyInFlight;
        power.setAttribute("aria-haspopup", "dialog");
        power.title = t("Locate {name} and open the country dossier", "ui", { name });
        power.addEventListener("click", async () => {
          if (power.disabled || power.hasAttribute("aria-busy")) return;
          const id = ++request;
          const current = () => request === id && state.activeScenarioId === activeScenarioId
            && state.projectFileBinding === projectFileBinding && sceneGeneration === state.sceneGeneration
            && !state.scenarioApplyInFlight && !getActiveModal();
          power.setAttribute("aria-busy", "true");
          try {
            await onPower(code, { current, trigger: origin(), hide });
          } catch {
            if (current()) showToast(t("Could not open the country dossier.", "ui"), { tone: "error" });
          } finally {
            power.removeAttribute("aria-busy");
          }
        });
        const swatch = element("span", "scenario-intro-swatch");
        swatch.style.backgroundColor = state.sovereignBaseColors?.[code] || country?.color_hex || "";
        swatch.setAttribute("aria-hidden", "true");
        power.append(swatch, element("span", "", name));
        powers.appendChild(power);
      });
      card.appendChild(powers);
    }
    if (presentation.layers.length) {
      const section = element("div", "scenario-intro-layers");
      section.appendChild(element("h3", "scenario-intro-heading", t("Featured in this scenario", "ui")));
      const list = element("ul", "");
      presentation.layers.forEach((layer) => list.appendChild(element("li", "", t(layer, "ui"))));
      section.appendChild(list);
      card.appendChild(section);
    }
    card.hidden = false;
    document.removeEventListener("keydown", onDocumentKeyDown);
    document.addEventListener("keydown", onDocumentKeyDown);
    if (focus) {
      const target = Array.from(card.querySelectorAll("button")).find(button => button.dataset.introAction === focus);
      (target || close).focus({ preventScroll: true });
    }
  };

  return { show, hide, get visible() { return !card.hidden; }, dispose: () => {
    hide();
    container.removeEventListener("pointerdown", onContainerPointerDown, true);
    card.remove();
  } };
}
