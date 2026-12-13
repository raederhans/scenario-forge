import {
  buildStrategicOperationVisual, getOperationGraphicPreset, getOperationalLinePreset, OPERATIONAL_LINE_STYLE_PRESETS,
} from "../../../core/renderer/operation_graphic_geometry.js";
import { renderStrategicFigure } from "../../../core/renderer/operation_graphics_editor_render_owner.js";

// A short sample in local screen coordinates. The editor and the map share
// the shape, border, direction, color, and terminal rendering code.
export function paintStrategicSample(host, { kind, stylePreset, width, stroke, opacity, flipped }) {
  const d3 = globalThis.d3;
  if (!host?.ownerDocument?.createElementNS || !d3?.line || !d3?.select) return;
  let svg = host.querySelector("svg.strategic-sample");
  if (!svg) {
    svg = host.ownerDocument.createElementNS("http://www.w3.org/2000/svg", "svg");
    svg.setAttribute("class", "strategic-sample");
    svg.setAttribute("aria-hidden", "true");
    svg.setAttribute("viewBox", "0 0 88 36");
    svg.setAttribute("width", "66");
    svg.setAttribute("height", "27");
    host.prepend(svg);
  }
  const key = JSON.stringify([kind, stylePreset, width, stroke, opacity, flipped]);
  if (key === svg.__sampleKey) return;
  const preset = OPERATIONAL_LINE_STYLE_PRESETS.includes(kind) ? getOperationalLinePreset : getOperationGraphicPreset;
  const geometryPreset = preset(kind);
  const points = kind === "rally" ? [[37, 29]] : geometryPreset.closed
    ? [[11, 21], [26, 7], [55, 5], [76, 15], [67, 29], [31, 30]]
    : [[6, 22], [29, 13], [56, 20], [82, 13]];
  const visual = buildStrategicOperationVisual({ points, width, stroke, opacity, flipped }, {
    kind, geometryPreset, stylePreset: preset(stylePreset || kind), zoom: 1, d3,
    projectSegments: path => [path], projectPoint: point => point,
  });
  renderStrategicFigure(d3.select(svg), "sample", () => visual);
  svg.__sampleKey = key;
}

export function updateStrategicHint(host, message, style) {
  if (!host) return;
  const label = host.querySelector?.(".strategic-sample-caption");
  if (label) {
    label.textContent = message;
  } else if (host.ownerDocument?.createElement && host.replaceChildren) {
    const copy = host.ownerDocument.createElement("span");
    copy.className = "strategic-sample-caption";
    copy.textContent = message;
    host.replaceChildren(copy);
  } else {
    host.textContent = message;
    return;
  }
  paintStrategicSample(host, style);
}
