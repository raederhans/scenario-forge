import { resolveDataUrl } from "../data_base_url.js";
import { buildScenarioDefenseLineEntries, loadDefenseLinePresets } from "./defense_line_presets.js";

const defenseLineScenarios = new Set(["hoi4_1936", "hoi4_1939", "tno_1962"]);
const packScenarios = new Set([...defenseLineScenarios, "rcw_1919"]);
const packRequests = new Map();

export function hasScenarioAnnotationPresets(scenarioId, group) {
  return group === "deployment" ? packScenarios.has(scenarioId)
    : defenseLineScenarios.has(scenarioId) || scenarioId === "rcw_1919";
}

function loadPack(scenarioId, fetchImpl) {
  if (!packRequests.has(scenarioId)) {
    const url = resolveDataUrl(`data/operational_presets/packs/${scenarioId}.json`);
    packRequests.set(scenarioId, fetchImpl(url).then(response => {
      if (!response.ok) throw new Error(`Scenario annotation pack: ${response.status}`);
      return response.json();
    }).catch(error => {
      packRequests.delete(scenarioId);
      throw error;
    }));
  }
  return packRequests.get(scenarioId);
}

export async function loadScenarioAnnotationEntries(scenarioId, group, language, fetchImpl = globalThis.fetch) {
  if (!hasScenarioAnnotationPresets(scenarioId, group)) return {};
  const [pack, defenseLines] = await Promise.all([
    loadPack(scenarioId, fetchImpl),
    group === "operations" && defenseLineScenarios.has(scenarioId)
      ? loadDefenseLinePresets({ fetchImpl }) : null,
  ]);
  const identity = entry => ({
    id: `preset_${scenarioId}_${entry.id}`,
    label: language === "zh" ? entry.label_zh : entry.label_en,
  });
  if (group === "deployment") {
    return { unitCounters: pack.counters.map(entry => ({
      ...identity(entry), lon: entry.lon, lat: entry.lat, nationTag: entry.nationTag,
      presetId: entry.presetId, echelon: entry.echelon, strengthText: entry.strengthText,
    })) };
  }
  const path = entry => ({
    ...identity(entry), kind: entry.kind, stylePreset: entry.kind,
    points: entry.points.map(point => [...point]), stroke: null, width: 0, opacity: 1,
    labelSize: 11, labelOnPath: false,
  });
  return {
    operationalLines: [
      ...buildScenarioDefenseLineEntries(defenseLines, scenarioId, [], { language }),
      ...pack.lines.map(entry => ({ ...path(entry), attachedCounterIds: [] })),
    ],
    operationGraphics: pack.graphics.map(path),
  };
}
