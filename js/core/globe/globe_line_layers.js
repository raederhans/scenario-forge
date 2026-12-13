function finiteNumber(value, fallback) {
  const number = Number(value);
  return Number.isFinite(number) ? number : fallback;
}

function safeColor(value, fallback) {
  return globalThis.d3?.color?.(value) ? value : fallback;
}

export function readStroke(style, color, alpha, width = 1.2) {
  return {
    color: safeColor(style?.color, color),
    width: Math.max(0, finiteNumber(style?.width, width)),
    alpha: Math.max(0, Math.min(1, finiteNumber(style?.opacity, alpha))),
  };
}

// Meshes from the editor and boundaries found from geographic rings use the
// same buckets. Combine countries with the same stroke into one canvas path.
export function createGlobeSubdivisions(state, getInternalBorderStrokeColor) {
  const parent = readStroke(state.styleConfig?.parentBorders, "#4b5563", 0.85, 1.1);
  const internal = readStroke(state.styleConfig?.internalBorders, "#cccccc", 1, 0.5);
  const parentCountries = state.parentBorderEnabledByCountry || {};
  const parents = state.parentBordersVisible !== false && parent.alpha > 0 && parent.width > 0
    && Object.values(parentCountries).some(Boolean);
  const internals = internal.alpha > 0 && internal.width > 0;
  const enabled = (parents || internals) && state.mapSemanticMode !== "blank"
    && !!state.activeScenarioId && state.activeScenarioId !== "blank_base";
  const countries = new Map();
  const layers = { parent: new Map(), province: new Map(), local: new Map() };

  function bucket(kind, color, width, alpha, minZoom) {
    if (!layers[kind].has(color)) {
      layers[kind].set(color, {
        geometry: { type: "MultiLineString", coordinates: [] },
        color, width, alpha, ...(minZoom ? { minZoom } : {}),
      });
    }
    return layers[kind].get(color).geometry.coordinates;
  }

  function forCountry(code) {
    if (!enabled || !code) return null;
    if (!countries.has(code)) {
      const targets = {};
      if (parents && parentCountries[code]) {
        targets.parent = bucket("parent", parent.color, parent.width * 0.95, parent.alpha * 0.6);
      }
      if (internals) {
        const color = getInternalBorderStrokeColor?.(code, internal.color) || internal.color;
        // A province can be seen on the overview. Reserve the denser local
        // mesh for the detail texture, as in the editor's close zoom pass.
        targets.province = bucket("province", color, internal.width * 1.1, internal.alpha * 0.34);
        targets.local = bucket("local", color, internal.width * 0.75, internal.alpha * 0.2, 2);
      }
      countries.set(code, targets);
    }
    return countries.get(code);
  }

  async function addClassified(classification, collect) {
    for (const kind of Object.keys(layers)) {
      for (const [code, mesh] of classification[kind] || []) {
        const target = forCountry(code)?.[kind];
        if (!target) continue;
        const lines = await collect([mesh]);
        for (const line of lines) target.push(line);
      }
    }
  }

  function strokes() {
    return Object.values(layers).flatMap(layer => [...layer.values()])
      .filter(stroke => stroke.geometry.coordinates.length);
  }
  return { enabled, forCountry, addClassified, strokes };
}
