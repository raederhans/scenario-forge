// Screen-space line weights; the caller has already applied the map transform.
const LAND_USE = {
  wetland: "#398c84",
  alluvium: "#729353",
  polder: "#bc963e",
  saltern: "#bd7360",
  salt_flat: "#e4cdab",
};

const LAYER_ORDER = ["landUse", "oldCoast", "hydrology", "settlements", "engineering"];
const INK = "#493b30";
const WATER_INK = "#184d71";
const PAPER = "#fff7df";

function labelPoints(context, entries, k, language, reserved = []) {
  // Reserve every symbol before placing any text. Coordinates here are in
  // CSS pixels relative to the projected origin, independent of pan and DPR.
  const boxes = reserved.map(([x, y]) => [x - 16, y - 16, x + 16, y + 16]);
  for (const { x, y, symbol } of entries) {
    if (symbol) boxes.push([x - 4, y - 4, x + 4, y + 4]);
  }
  context.scale(1 / k, 1 / k);
  context.setLineDash([]);
  context.textAlign = "center";
  context.textBaseline = "middle";
  context.lineWidth = 2.8;
  context.strokeStyle = PAPER;
  for (const { x, y, props, symbol, minZoom } of entries.sort((a, b) => a.minZoom - b.minZoom)) {
    if (k < minZoom) continue;
    const name = props.name?.[language] || props.name?.en;
    if (!name) continue;
    const water = props.layer === "hydrology";
    const size = (symbol || water ? 11 : 10) + (reserved.length ? 1 : 0);
    context.font = water
      ? 'italic 12px Georgia, "Noto Serif SC", serif'
      : `500 ${size}px "Inter", "Microsoft YaHei", sans-serif`;
    const hw = context.measureText(name).width / 2 + 2;
    // The old city label sits immediately west of the new settlement.
    const offsets = props.insetReference ? [[-hw - 7, -7], [-hw - 7, 8], [0, -15]]
      : symbol && reserved.length ? [[hw + 18, 0], [-hw - 18, 0], [0, -26], [0, 26]]
      : props.id === "new_venice" ? [[hw + 5, -16], [0, -18], [hw + 5, 16]]
      : symbol ? [[hw + 5, 0], [-hw - 5, 0], [0, -13], [0, 13]] : [[0, 0]];
    for (const [dx, dy] of offsets) {
      const cx = x + dx;
      const cy = y + dy;
      const rect = [cx - hw, cy - 8, cx + hw, cy + 8];
      if (boxes.some(([l, t, r, b]) => l < rect[2] && t < rect[3] && r > rect[0] && b > rect[1])) continue;
      boxes.push(rect);
      context.fillStyle = water ? WATER_INK : INK;
      context.strokeText(name, cx, cy);
      context.fillText(name, cx, cy);
      break;
    }
  }
}

export function drawAtlantropaGeography({
  context, projection, pathCanvas, k = 1, data, layers, language, riverStyle, inset,
}) {
  if (!context || !pathCanvas || !projection || !data?.features?.length || !(k > 0)) return;
  const enabled = LAYER_ORDER.filter(layer => layers?.[layer]);
  if (!enabled.length) return;
  const labels = [];
  const water = riverStyle?.color || "#3b82f6";
  const riverWidth = Math.max(0.7, Math.min(4, Number(riverStyle?.width) || 0.5) * 1.3);
  function stroke(color, width, dash = []) {
    context.strokeStyle = color;
    context.lineWidth = width / k;
    context.setLineDash(dash.map(length => length / k));
    context.stroke();
  }
  function label(coords, props, minZoom, symbol = false) {
    const projected = coords && projection(coords);
    if (!projected || !projected.every(Number.isFinite)) return;
    const [x, y] = projected;
    labels.push({ x: x * k, y: y * k, symbol, props, minZoom });
    if (!symbol) return;
    const radius = Math.min(2.8, 1 + k / 10) / k;
    context.beginPath();
    if (props.kind === "town") {
      context.arc(x, y, radius, 0, 2 * Math.PI);
    } else {
      context.rect(x - radius, y - radius, 2 * radius, 2 * radius);
    }
    context.fillStyle = props.kind === "town" ? INK : WATER_INK;
    context.fill();
    stroke(PAPER, 1);
  }
  context.save();
  try {
    context.lineJoin = "round";
    context.lineCap = "round";
    for (const layer of enabled) {
      for (const feature of data.features) {
        const props = feature.properties;
        if (props?.layer !== layer) continue;
        const { kind } = props;
        if (feature.geometry.type === "Point") continue;
        context.beginPath();
        pathCanvas(feature);
        if (layer === "landUse") {
          context.fillStyle = LAND_USE[kind] + "80";
          context.fill();
          stroke(LAND_USE[kind], 0.65);
          label(props.anchor, props, 25);
        } else if (kind === "coast") {
          stroke("#fff5db92", 2.1, [4, 3]);
          if (inset) stroke("#ab5032", 1.65, [5, 4]);
          else stroke("#574331da", 1, [4, 3]);
        } else if (kind === "lake") {
          context.fillStyle = "#509abd45";
          context.fill();
          stroke(WATER_INK, 0.8);
          label(props.anchor, props, 12);
        } else if (kind === "rail") {
          stroke(PAPER, inset ? 3 : 2.2);
          if (inset) {
            stroke(INK, 1.6);
            stroke(PAPER, 0.7, [1, 4]);
          } else stroke(INK, 1.2, [4, 2]);
        } else if (kind === "levee") {
          stroke(INK, 1.8);
          stroke(PAPER, 0.8, [2, 3]);
        } else {
          const width = kind === "river" ? riverWidth : riverWidth * 0.82;
          stroke(riverStyle?.outlineColor || "#e2efff", width + 0.45);
          stroke(water, width);
          if (inset && (props.id === "po" || props.id === "adige")) {
            label(feature.geometry.coordinates[0], { ...props, insetReference: true }, 12);
          }
        }
      }
    }
    // Render point symbols last so track endpoints cannot obscure them.
    const reserved = [];
    if (inset && layers.settlements) label(inset.venice, {
      name: { en: "Venice", zh: "威尼斯" }, kind: "town", insetReference: true,
    }, 12, true);
    for (const feature of data.features) {
      const props = feature.properties;
      if (feature.geometry.type !== "Point") continue;
      if (inset?.pins.includes(props?.id)) {
        const point = projection(feature.geometry.coordinates);
        if (point) reserved.push(point.map(value => value * k));
      }
      if (!layers[props?.layer]) continue;
      label(feature.geometry.coordinates, props, props.kind === "town" ? 12 : 20, true);
    }
    if (k >= 12 && labels.length) labelPoints(context, labels, k, language, reserved);
  } finally {
    context.restore();
  }
}
