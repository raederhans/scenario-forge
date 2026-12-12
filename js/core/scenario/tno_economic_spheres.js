import { getTnoRelations } from "./tno_layers.js";

// Color and label identify the sphere, independent of a country's editable palette.
const spheres = {
  USA: ["美国", "United States", "#315b95"],
  GER: ["德国", "Germany", "#484548"],
  JAP: ["日本", "Japan", "#82132e"],
  ITA: ["意大利", "Italy", "#6d8e60"],
  IBR: ["伊比利亚", "Iberia", "#c6ac82"],
  TUR: ["土耳其", "Türkiye", "#be6148"],
  BRA: ["巴西", "Brazil", "#488771"],
  ARG: ["阿根廷", "Argentina", "#729dc1"],
  MEX: ["墨西哥", "Mexico", "#a17b34"],
};

export const economicSphereTags = Object.keys(spheres);
export const isEconomicSphere = tag => typeof tag === "string" && Object.hasOwn(spheres, tag);

export function sphereOption(tag, zh) {
  if (!isEconomicSphere(tag)) return null;
  const [chinese, english, color] = spheres[tag];
  return { label: zh ? chinese + "经济圈" : english + " sphere", color };
}

export function getEconomicSphere(state, tag) {
  if (state.activeScenarioId !== "tno_1962") return undefined;
  const edits = state.politicalOverrides?.[tag];
  if (edits && Object.hasOwn(edits, "sphere")) return edits.sphere;
  return getTnoRelations()?.byTag[tag]?.sphere;
}
