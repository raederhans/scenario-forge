import { geographyKeys, loadAtlantropaGeography, normalizeAtlantropaLayers } from "../../core/scenario/tno_layers.js";
import { callRuntimeHook } from "../../core/state/index.js";
import { setAppearanceVisibilityState } from "../../core/state/actions/appearance_visibility_actions.js";
import { focusGeoBounds } from "../../core/map_renderer/public.js";

const labels = {
  oldCoast: ["工程前海岸线", "Pre-project coastline"],
  hydrology: ["退海后水系", "Post-drainage rivers"],
  settlements: ["新城与交通", "Towns and connections"],
  landUse: ["围垦与盐碱地", "Reclamation and salt flats"],
  engineering: ["水利设施", "Waterworks"],
};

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
      const manifest = state.activeScenarioManifest;
      message.textContent = "";
      if (checked) {
        input.disabled = true;
        try {
          await loadAtlantropaGeography();
        } catch {
          input.checked = false;
          message.textContent = local(["图层加载失败，请重试。", "Layer unavailable. Try again."]);
          return;
        } finally {
          input.disabled = false;
        }
      }
      if (state.activeScenarioId !== "tno_1962" || manifest !== state.activeScenarioManifest) return;
      state.atlantropaLayers = normalizeAtlantropaLayers({ ...state.atlantropaLayers, [key]: checked });
      if (key === "hydrology" && checked && !state.showRivers) {
        setAppearanceVisibilityState(state, "showRivers", true);
        const rivers = documentRef.getElementById("toggleRivers");
        if (rivers) rivers.checked = true;
        void callRuntimeHook(state, "ensureContextLayerDataFn", "rivers", { reason: "toolbar-toggle", renderNow: true });
      }
      renderDirty("atlantropa-geography");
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
      text.textContent = local(labels[key]);
      if (!input.disabled) input.checked = !!state.atlantropaLayers?.[key];
    }
  };
}
