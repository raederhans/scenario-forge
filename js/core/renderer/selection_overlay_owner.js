import { startEditorTiming } from "../perf/editor_feedback.js";
import { t } from "../i18n.js";
import { normalizeHexColor } from "../color_hex_utils.js";

export function createSelectionOverlayOwner({
  getOverlayProjectionSignature,
  getTopologyRevision,
  getDevSelectionIds,
  getTerritoryPreview = () => null,
  getInspectorSelection,
  getLandFeatures,
  getLandIndex,
  getRuntimeTopology,
  getTopojson,
  getFeatureId,
  getEntityFeatureId,
  getCountryMembership,
  getCountryMembershipRevision,
  getSelectionBoundary = () => null,
  getSelectionBoundaryRevision = () => 0,
  getZoomScale = () => 1,
  getDevGroup,
  getInspectorGroup,
  getPath,
  isDevDirty,
  isInspectorDirty,
  markDevClean,
  markInspectorClean,
}) {
  let lastDevSignature = null;
  let lastInspectorSignature = null;
  let lastDevGroup = null;
  let lastInspectorGroup = null;
  let lastDevPath = null;
  let lastInspectorPath = null;
  let lastInspectorWidth = null;
  let inspectorFallback = false;
  // Country paths only. Explicit groups and temporary brush previews have
  // different shell-adoption rules and can change on every pointer move.
  const countries = new Map();
  let countryBytes = 0, countryPath = null, countryVersion = "";
  function projectedCountry(code, ids, path) {
    const version = JSON.stringify([getOverlayProjectionSignature(), getTopologyRevision(),
      getSelectionBoundaryRevision(), getCountryMembershipRevision?.()]);
    if (countryPath !== path || countryVersion !== version) {
      countries.clear();
      countryBytes = 0;
      countryPath = path;
      countryVersion = version;
    }
    const key = JSON.stringify([code, ids]);
    const cached = countries.get(key);
    if (cached) {
      countries.delete(key);
      countries.set(key, cached);
      return { ...cached, hit: true };
    }
    const boundary = getSelectionBoundary(new Set(ids), { adoptPassive: false, countryOutline: true });
    if (!boundary) return null;
    const d = path(boundary);
    if (!d) return null;
    const bytes = (d.length + key.length) * 2;
    const limit = 4 * 1024 * 1024;
    if (bytes <= limit) {
      while (countries.size >= 8 || countryBytes + bytes > limit) {
        const oldest = countries.keys().next().value;
        countryBytes -= countries.get(oldest).bytes;
        countries.delete(oldest);
      }
      // Keep only the projected path, not the full geographic point arrays.
      countries.set(key, { d, bytes });
      countryBytes += bytes;
    }
    return { d };
  }

  function normalizeIds(ids) {
    return Array.isArray(ids) ? ids.map((id) => String(id || "").trim()).filter(Boolean) : [];
  }

  function getInspectorOverlaySignature() {
    const selection = getInspectorSelection();
    return JSON.stringify([
      getOverlayProjectionSignature(),
      String(selection.countryCode || "").trim().toUpperCase(),
      normalizeIds(selection.featureIds),
      !!selection.groupMode,
      String(selection.label || ""),
      getLandFeatures()?.length || 0,
      getSelectionBoundaryRevision(),
      selection.countryCode && !selection.featureIds?.length ? getCountryMembershipRevision() : null,
      getTopologyRevision(),
    ]);
  }

  function getDevSelectionOverlaySignature(preview) {
    const ids = getDevSelectionIds();
    const previewIds = preview?.focus?.featureIds ?? preview?.featureIds;
    return [
      getOverlayProjectionSignature(),
      ids,
      ids?.length || 0,
      Number(getTopologyRevision() || 0),
      getLandFeatures()?.length || 0,
      ids?.length > 50 || previewIds?.length ? getSelectionBoundaryRevision() : 0,
      preview?.color,
      preview?.focus?.kind,
      previewIds,
      previewIds?.length || 0,
    ];
  }

  function buildDevSelectionOverlayData(orderedIds, fallbackFeatures, requireAllMembers = false) {
    const topojson = getTopojson();
    const topology = getRuntimeTopology();
    if ((!requireAllMembers && fallbackFeatures.length <= 1) || !orderedIds.length
      || typeof topojson?.merge !== "function" || !topology?.objects) {
      return fallbackFeatures;
    }
    const requestedIds = new Set(orderedIds);
    const featureIds = requireAllMembers ? orderedIds : fallbackFeatures.map((feature) => getFeatureId(feature));
    const selectedIds = new Set(featureIds);
    if (requestedIds.size !== orderedIds.length || selectedIds.size !== featureIds.length
      || featureIds.some((id) => !id || !requestedIds.has(id))) {
      return fallbackFeatures;
    }
    const geometriesById = new Map();
    for (const objectName of ["political", "scenario_atlantropa"]) {
      const geometries = topology.objects[objectName]?.geometries;
      if (!Array.isArray(geometries)) continue;
      for (const geometry of geometries) {
        const id = getEntityFeatureId(geometry);
        if (!selectedIds.has(id)) continue;
        if (geometriesById.has(id)) return fallbackFeatures;
        geometriesById.set(id, geometry);
      }
    }
    if (geometriesById.size !== selectedIds.size) return fallbackFeatures;
    try {
      const mergedShape = topojson.merge(topology, featureIds.map((id) => geometriesById.get(id)));
      if (!mergedShape) return fallbackFeatures;
      return [{
        type: "Feature",
        devSelectionKey: `merged:${JSON.stringify(featureIds)}`,
        properties: { id: "dev-selection-merged-overlay", selectionGeometry: "topology-boolean-merge" },
        geometry: mergedShape,
      }];
    } catch {
      return fallbackFeatures;
    }
  }

  function buildTerritoryPreviewData(orderedIds, features, path) {
    if (!features.length) return [];
    const fillPath = path({ type: "FeatureCollection", features });
    if (!fillPath) return [];
    const overlayData = [{ previewPart: "fill", devSelectionKey: "preview-fill", path: fillPath }];
    // The paint contour graph removes interior seams between changed parcels.
    // While it builds, use topology when available and keep the painted area visible.
    const boundary = getSelectionBoundary(new Set(orderedIds));
    let outlinePath = boundary && path(boundary);
    if (!outlinePath && features.length <= 50) {
      const merged = buildDevSelectionOverlayData(orderedIds, features);
      if (merged.length === 1) outlinePath = path(merged[0]);
    }
    if (outlinePath) {
      for (const previewPart of ["halo", "outline"]) {
        overlayData.push({ previewPart, devSelectionKey: `preview-${previewPart}`, path: outlinePath });
      }
    }
    return overlayData;
  }

  function renderDevSelectionOverlay(preview = getTerritoryPreview()) {
    const group = getDevGroup();
    const path = getPath();
    if (!group || !path) return;
    const previewIds = preview?.focus?.featureIds ?? preview?.featureIds;
    const previewColor = previewIds?.length && preview?.focus?.kind !== "unchanged" ? normalizeHexColor(preview.color) : null;
    const orderedIds = normalizeIds(preview?.focus?.featureIds ?? (previewColor ? previewIds : getDevSelectionIds()));
    const landIndex = getLandIndex();
    const data = orderedIds
      .map((featureId) => landIndex?.get(featureId) || null)
      .filter(Boolean);
    const outlineOnly = orderedIds.length > 50;
    let overlayData;
    let geometry = null;
    if (previewColor) {
      overlayData = buildTerritoryPreviewData(orderedIds, data, path);
    } else if (outlineOnly) {
      geometry = getSelectionBoundary(new Set(orderedIds), { adoptPassive: true });
      if (geometry) {
        overlayData = [true, false].map(halo => ({ type: "Feature", geometry, halo,
          devSelectionKey: halo ? "boundary-halo" : "boundary" }));
      } else {
        const [[x0, y0], [x1, y1]] = path.bounds({ type: "FeatureCollection", features: data });
        overlayData = Number.isFinite(x0) ? [{ devSelectionKey: "bounds", path: `M${x0},${y0}H${x1}V${y1}H${x0}Z` }] : [];
      }
    } else {
      overlayData = buildDevSelectionOverlayData(orderedIds, data);
    }

    const selection = group
      .selectAll("path.dev-selected-feature")
      .data(overlayData, (feature, index) => feature?.devSelectionKey || getFeatureId(feature) || `dev-selection-${index}`);

    selection
      .enter()
      .append("path")
      .attr("role", "presentation")
      .attr("aria-hidden", "true")
      .attr("vector-effect", "non-scaling-stroke")
      .merge(selection)
      .attr("class", d => d.previewPart ? `dev-selected-feature territory-preview-${d.previewPart}` : "dev-selected-feature")
      // Pass D3 a single projected path for the halo and stroke of a shared boundary.
      .attr("d", geometry ? path(geometry) : d => d.path ?? path(d))
      .attr("fill", d => d.previewPart === "fill" ? previewColor
        : previewColor || outlineOnly ? "none" : "rgba(14, 165, 233, 0.14)")
      .attr("fill-opacity", previewColor ? 0.78 : null)
      .attr("stroke", d => {
        if (d.previewPart) return { fill: "none", halo: "#ffffff", outline: "#15283b" }[d.previewPart];
        return d.halo ? "rgba(255, 255, 255, 0.55)" : "rgba(14, 165, 233, 0.94)";
      })
      .attr("stroke-width", d => d.previewPart === "halo" || d.halo ? 3.85 : 1.35);

    selection.exit().remove();
    group
      .attr("aria-hidden", overlayData.length ? "false" : "true")
      .attr("aria-label", overlayData.length ? t("{count} parcels selected", "ui", { count: data.length }) : null);
  }

  function renderInspectorHighlightOverlay() {
    const group = getInspectorGroup();
    if (!group) return;
    const path = getPath();
    if (!path) return;
    const selectionState = getInspectorSelection();
    const featureIds = Array.isArray(selectionState.featureIds)
      ? Array.from(new Set(selectionState.featureIds.map((id) => String(id || "").trim()).filter(Boolean)))
      : [];
    const code = String(selectionState.countryCode || "").trim().toUpperCase();
    if (!featureIds.length && !code) {
      group.selectAll("path.inspector-highlight").remove();
      group.attr("aria-hidden", "true");
      return;
    }
    const finish = startEditorTiming("selection-highlight", { code });
    const { memberIds, outlineIds } = featureIds.length
      ? { memberIds: featureIds, outlineIds: featureIds } : getCountryMembership(code);
    const country = !featureIds.length && memberIds.length
      ? projectedCountry(code, outlineIds, path) : null;
    const landIndex = getLandIndex();
    const featureLookup = country || landIndex?.size ? landIndex
      : new Map((getLandFeatures() || []).map(feature => [getFeatureId(feature), feature]).filter(([id]) => id));
    const data = country ? [] : memberIds.map(id => featureLookup.get(id)).filter(Boolean);
    const renderAsGroup = featureIds.length !== 1 || selectionState.groupMode === true;
    // A country outline also spans its non-interactive shell parcels: by owner for
    // a country, by surrounding members for an explicit group.
    let geometry = !country && featureIds.length && renderAsGroup && memberIds.length
      ? getSelectionBoundary(new Set(outlineIds), {
        adoptPassive: featureIds.length > 0, countryOutline: !featureIds.length,
      }) : null;
    if (!country && renderAsGroup && memberIds.length && !geometry) {
      const merged = buildDevSelectionOverlayData(outlineIds, data, true);
      if (merged !== data) geometry = merged[0].geometry;
    }
    inspectorFallback = renderAsGroup && !country && !geometry;
    const overlayData = country || geometry
      ? [true, false].map(halo => ({ type: "Feature", geometry, halo,
        inspectorHighlightKey: halo ? "boundary-halo" : "boundary" }))
      : data;
    const selection = group
      .selectAll("path.inspector-highlight")
      .data(overlayData, (d, index) => d?.inspectorHighlightKey || getFeatureId(d) || `${code}-${index}`);

    selection
      .enter()
      .append("path")
      .attr("class", "inspector-highlight")
      .attr("role", "presentation")
      .attr("aria-hidden", "true")
      .attr("vector-effect", "non-scaling-stroke")
      .merge(selection)
      .attr("d", country?.d ?? (geometry ? path(geometry) : path))
      .attr("fill", "none")
      .attr("stroke", d => d.halo ? "#ffffff" : "#1d64f2")
      .attr("stroke-opacity", d => d.halo ? 0.55 : 1);

    selection.exit().remove();
    updateInspectorWidth();
    group
      .attr("aria-hidden", overlayData.length ? "false" : "true")
      .attr("aria-label", overlayData.length
        ? `Inspector highlight overlay for ${selectionState.label || code || "feature group"}`
        : "Inspector highlight overlay");
    finish({ count: memberIds.length, cached: !!country?.hit });
  }

  function updateInspectorWidth() {
    const width = inspectorFallback ? 1 : 1.25 + Math.max(0, Math.min(6, getZoomScale() - 2)) * 0.125;
    getInspectorGroup().selectAll("path.inspector-highlight")
      .attr("stroke-width", d => d.halo ? width + 2.5 : width);
    lastInspectorWidth = width;
  }

  function renderDevSelectionOverlayIfNeeded({ force = false } = {}) {
    const group = getDevGroup();
    const path = getPath();
    if (!group || !path) return;
    const preview = getTerritoryPreview();
    const signature = getDevSelectionOverlaySignature(preview);
    if (!force && !isDevDirty() && group === lastDevGroup && path === lastDevPath
      && signature.every((value, index) => value === lastDevSignature[index])) return;
    renderDevSelectionOverlay(preview);
    markDevClean();
    lastDevSignature = signature;
    lastDevGroup = group;
    lastDevPath = path;
  }

  function renderInspectorHighlightOverlayIfNeeded({ force = false } = {}) {
    const group = getInspectorGroup();
    const path = getPath();
    if (!group || !path) return;
    const signature = getInspectorOverlaySignature();
    if (!force && !isInspectorDirty() && signature === lastInspectorSignature && group === lastInspectorGroup && path === lastInspectorPath) {
      const width = inspectorFallback ? 1 : 1.25 + Math.max(0, Math.min(6, getZoomScale() - 2)) * 0.125;
      if (width !== lastInspectorWidth) updateInspectorWidth();
      return;
    }
    renderInspectorHighlightOverlay();
    markInspectorClean();
    lastInspectorSignature = signature;
    lastInspectorGroup = group;
    lastInspectorPath = path;
  }

  return Object.freeze({
    renderDevSelectionOverlay,
    renderDevSelectionOverlayIfNeeded,
    renderInspectorHighlightOverlay,
    renderInspectorHighlightOverlayIfNeeded,
  });
}
