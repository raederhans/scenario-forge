import { geographyKeys, loadAtlantropaGeography, normalizeAtlantropaLayers } from "../../core/scenario/tno_layers.js";
import { callRuntimeHook } from "../../core/state/index.js";
import { setAppearanceVisibilityState } from "../../core/state/actions/appearance_visibility_actions.js";
import { focusGeoBounds } from "../../core/map_renderer/public.js";

export const atlantropaLayerLabels = {
  oldCoast: ["工程前海岸线", "Pre-project coastline"],
  hydrology: ["退海后水系", "Post-drainage rivers"],
  settlements: ["新城与交通", "Towns and connections"],
  landUse: ["围垦与盐碱地", "Reclamation and salt flats"],
  engineering: ["水利设施", "Waterworks"],
};

// The layer panel and the tour's explicit "apply" action must agree about
// upstream river visibility. Merely previewing a tour never calls this.
export function setAtlantropaLayers(state, layers, { documentRef = document, changedLayer } = {}) {
  if (state.activeScenarioId !== "tno_1962") return false;
  const next = normalizeAtlantropaLayers(layers);
  const changed = geographyKeys.some(key => !!next[key] !== !!state.atlantropaLayers?.[key]);
  const enableRivers = (!changedLayer || changedLayer === "hydrology") && !!next.hydrology && !state.showRivers;
  const enableCoast = state.showScenarioAtlantropa === false && Object.keys(next).length > 0;
  if (!changed && !enableRivers && !enableCoast) return false;
  if (enableCoast) setAppearanceVisibilityState(state, "showScenarioAtlantropa", true);
  state.atlantropaLayers = next;
  if (enableRivers) {
    setAppearanceVisibilityState(state, "showRivers", true);
    const rivers = documentRef.getElementById("toggleRivers");
    if (rivers) rivers.checked = true;
    void callRuntimeHook(state, "ensureContextLayerDataFn", "rivers", { reason: "toolbar-toggle", renderNow: true });
  }
  return true;
}

export function createAtlantropaControls(state, renderDirty, documentRef = document) {
  const host = documentRef.getElementById("atlantropaGeography");
  if (!host) return () => {};
  const local = pair => pair[state.currentLanguage === "zh" ? 0 : 1];
  const title = documentRef.createElement("h3");
  title.className = "appearance-control-card-title";
  const stack = documentRef.createElement("div");
  stack.className = "appearance-control-card-stack";
  const message = documentRef.createElement("div");
  message.className = "inspector-empty-note";
  message.setAttribute("role", "status");
  const focus = documentRef.createElement("button");
  focus.type = "button";
  focus.className = "sidebar-action-secondary";
  focus.addEventListener("click", () => focusGeoBounds([11.95, 44.07, 13.35, 45.64], { maxScale: 42 }));
  const toggles = geographyKeys.map(key => {
    const label = documentRef.createElement("label");
    label.className = "toggle-label";
    const input = documentRef.createElement("input");
    input.type = "checkbox";
    input.className = "checkbox-input";
    input.dataset.atlantropaLayer = key;
    const text = documentRef.createElement("span");
    label.append(input, text);
    stack.append(label);
    input.addEventListener("change", async () => {
      const checked = input.checked;
      const { activeScenarioManifest, projectFileBinding, sceneGeneration } = state;
      const current = () => state.activeScenarioId === "tno_1962" && !state.scenarioApplyInFlight
        && state.activeScenarioManifest === activeScenarioManifest && state.projectFileBinding === projectFileBinding
        && state.sceneGeneration === sceneGeneration && state.showScenarioAtlantropa !== false;
      message.textContent = "";
      let failed = false;
      if (checked && current()) {
        input.disabled = true;
        try { await loadAtlantropaGeography(); }
        catch { failed = true; }
        finally { input.disabled = false; }
      }
      if (!current() || failed) {
        input.checked = !!state.atlantropaLayers?.[key];
        if (current()) message.textContent = local(["图层加载失败，请重试。", "Layer unavailable. Try again."]);
        return;
      }
      if (setAtlantropaLayers(state, { ...state.atlantropaLayers, [key]: checked }, { documentRef, changedLayer: key })) {
        renderDirty("atlantropa-geography");
      }
    });
    return { key, input, text };
  });
  stack.append(focus, message);
  host.append(title, stack);
  return () => {
    host.hidden = state.activeScenarioId !== "tno_1962" || state.showScenarioAtlantropa === false;
    if (host.hidden) return;
    title.textContent = local(["亚特兰托帕 · 地理推演", "Atlantropa · geographic scenario"]);
    focus.textContent = local(["定位北亚得里亚海", "Locate the northern Adriatic"]);
    for (const { key, input, text } of toggles) {
      text.textContent = local(atlantropaLayerLabels[key]);
      if (!input.disabled) input.checked = !!state.atlantropaLayers?.[key];
    }
  };
}
