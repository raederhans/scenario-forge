import { getGlobeLandmarkContext } from "./globe_landmark_policy.js";

export function visibleMonument(site, frame) {
  if (site.kind !== "monument") return frame.zoom >= Math.max(22, site.minZoom || 0);
  if (frame.zoom < Math.max(32, site.minZoom || 0)) return false;
  const [lon, lat] = site.coordinates.map(a => a * Math.PI / 180);
  const { eye, axes, distance, cssHeight, sy } = frame;
  const z = (eye[0] - Math.sin(lon) * Math.cos(lat)) * axes[6]
    + (eye[1] - Math.sin(lat)) * axes[7] + (eye[2] - Math.cos(lon) * Math.cos(lat)) * axes[8];
  if (z <= 0.) return false;
  // A stylized silhouette occupies at least a 1.6 km block at globe scale.
  // Delay distant landmarks until that footprint spans four CSS pixels.
  const span = Math.max(1600, Math.min(3400, (site.heightMeters || 0) * 6));
  return span / 6371000 * (cssHeight / (2 * sy)) * distance / z >= 4;
}

export function createTerrainSites(gl, compile, snapshot, notify) {
  const controller = new AbortController();
  const { signal } = controller;
  const { scenarioId, year, modern } = getGlobeLandmarkContext({
    activeScenarioId: snapshot.scenarioId, activeScenarioManifest: { bookmark_date: snapshot.bookmarkDate },
  });
  let index, models, labels, loading, failed = false;
  let previous, group;
  async function load() {
    try {
      const [data, modelModule, textModule] = await Promise.all([
        snapshot.loadSettlements({ signal }),
        import("./globe_city_models.js"), import("./globe_terrain_labels.js"),
      ]);
      if (signal.aborted || gl.isContextLost()) return;
      index = data;
      models = modelModule.createCityModels(gl, compile);
      if (typeof OffscreenCanvas === "function") labels = textModule.createTerrainLabels(gl, compile);
      notify();
    } catch (error) {
      if (!signal.aborted) console.warn("[globe] Terrain sites unavailable.", error);
    }
  }
  function draw(frame, options) {
    if (failed || !snapshot.loadSettlements || frame.zoom < 8 ||
        !(options.buildings || options.landmarks || options.placeLabels)) return;
    loading ||= load();
    if (!index) return;
    const m = frame.camera;
    if (!previous || previous.zoom !== frame.zoom || previous.x !== m[6] ||
        previous.y !== m[7] || previous.z !== m[8] || previous.sx !== frame.sx) {
      previous = { x: m[6], y: m[7], z: m[8], zoom: frame.zoom, sx: frame.sx };
      const center = [Math.atan2(m[6], m[8]), Math.asin(Math.min(1, Math.max(-1, m[7])))].map(a => a * 180 / Math.PI);
      group = index.query({ center, zoom: frame.zoom, angularRadius: Math.min(.36, 1.65 * Math.hypot(frame.sx, frame.sy)),
        cityLimit: frame.compact ? 28 : 80, landmarkLimit: frame.compact ? 8 : 24 });
    }
    const { cities, landmarks } = group;
    const sites = options.landmarks ? landmarks.filter(site => visibleMonument(site, frame)) : [];
    try {
      frame.scenarioId = scenarioId;
      frame.year = year;
      frame.vegetation = options.vegetation;
      frame.historical = !modern;
      if (options.buildings || sites.length) models?.draw(frame, options.buildings ? cities : [], sites);
      if (options.placeLabels && !frame.cinematic) {
        // Only named landmarks compete with cities. Avoid filling the map
        // with every station and airport in a compact urban area.
        const monuments = sites.filter(item => item.kind === "monument");
        const selected = monuments.findIndex(item => item.id === frame.focusedMonument);
        if (selected > 0) monuments.unshift(...monuments.splice(selected, 1));
        labels?.draw(frame, [...monuments, ...cities]);
      }
    } catch (error) {
      failed = true;
      console.warn("[globe] Could not draw terrain sites.", error);
    }
  }
  return {
    draw, get ready() { return !!models && !failed; },
    get bytes() { return (models?.bytes || 0) + (labels?.bytes || 0); },
    dispose() {
      controller.abort();
      labels?.dispose();
      models?.dispose();
    },
  };
}
