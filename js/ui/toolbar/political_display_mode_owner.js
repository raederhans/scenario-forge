import { callRuntimeHook } from "../../core/state/index.js";
import { getPoliticalDisplayLegend, isPoliticalDisplayModeSupported } from "../../core/political_display_mode.js";
import { setPoliticalDisplayModeState } from "../../core/state/actions/political_display_mode_actions.js";
import { LegendManager } from "../../core/legend_manager.js";
import { syncStyledSelect } from "../styled_selects.js";
import { getTnoRelations, loadTnoRelations } from "../../core/scenario/tno_layers.js";

export function createPoliticalDisplayModeOwner({ runtimeState, t = (key) => key, documentRef = globalThis.document }) {
  const select = documentRef.getElementById("politicalDisplayMode");
  const status = documentRef.getElementById("politicalDisplayModeStatus");
  const legendNode = documentRef.getElementById("politicalDisplayModeLegend");
  let legendSignature;
  let sphereOption, loading, failed;
  setPoliticalDisplayModeState(runtimeState, runtimeState.politicalDisplayMode);

  function render() {
    const supported = isPoliticalDisplayModeSupported(runtimeState);
    const tno = runtimeState.activeScenarioId === "tno_1962";
    const zh = runtimeState.currentLanguage === "zh";
    if (!tno && runtimeState.politicalDisplayMode === "economic_sphere" && !runtimeState.scenarioApplyInFlight) {
      setPoliticalDisplayModeState(runtimeState, "country");
    }
    if (!supported && !runtimeState.scenarioApplyInFlight) setPoliticalDisplayModeState(runtimeState, "country");
    if (select) {
      if (tno) {
        if (!sphereOption) {
          sphereOption = documentRef.createElement("option");
          sphereOption.value = "economic_sphere";
          select.append(sphereOption);
        }
        const label = zh ? "经济圈" : "Economic spheres";
        if (sphereOption.textContent !== label) sphereOption.textContent = label;
      } else if (sphereOption) {
        sphereOption.remove();
        sphereOption = null;
      }
      select.value = runtimeState.politicalDisplayMode;
      select.disabled = !supported || !!runtimeState.scenarioApplyInFlight || (!!loading && loading === runtimeState.activeScenarioManifest);
      syncStyledSelect(select);
    }
    if (status) status.textContent = supported ? "" : t("This scenario has no alliance or government data.", "ui");
    if (status && tno && failed && failed === runtimeState.activeScenarioManifest) {
      status.textContent = zh ? "经济圈载入失败，请重新选择。" : "Economic spheres unavailable. Select again to retry.";
    }
    const legend = getPoliticalDisplayLegend(runtimeState);
    const signature = JSON.stringify(legend);
    if (!legendNode || signature === legendSignature) return;
    legendSignature = signature;
    legendNode.hidden = !legend;
    legendNode.replaceChildren();
    if (!legend) return;
    for (const entry of legend.entries) {
      const row = documentRef.createElement("div");
      row.className = "map-legend-row";
      const swatch = documentRef.createElement("span");
      swatch.className = "map-legend-swatch";
      swatch.style.backgroundColor = entry.color;
      swatch.setAttribute("aria-hidden", "true");
      const label = documentRef.createElement("span");
      label.textContent = entry.label;
      row.append(swatch, label);
      legendNode.appendChild(row);
    }
    const note = documentRef.createElement("p");
    note.className = "hint";
    note.textContent = legend.note;
    legendNode.appendChild(note);
  }

  select?.addEventListener("change", async () => {
    const mode = select.value;
    failed = null;
    if (mode === "economic_sphere" && !getTnoRelations()) {
      const manifest = runtimeState.activeScenarioManifest;
      loading = manifest;
      select.disabled = true;
      syncStyledSelect(select);
      try {
        await loadTnoRelations();
      } catch {
        failed = manifest;
        return;
      } finally {
        if (loading === manifest) loading = null;
        render();
      }
      if (manifest !== runtimeState.activeScenarioManifest || runtimeState.scenarioApplyInFlight) return;
    }
    setPoliticalDisplayModeState(runtimeState, mode);
    callRuntimeHook(runtimeState, "refreshColorStateFn", { renderNow: true });
    LegendManager.showControl(runtimeState);
    render();
  });
  return { render };
}
