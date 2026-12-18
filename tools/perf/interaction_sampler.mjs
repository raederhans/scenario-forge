// Serialized by Playwright. Keep all browser-side bindings inside this function.
// Sample the renderer and SVG at animation callbacks, never poll status() on the
// animation path (status computes geographic bounds and raster diagnostics).
export async function installInteractionSampler() {
  const api = globalThis.__scenarioForgeTestApi;
  const { state, renderer, rasterTrial, resourceSnapshot } = await api.internals();
  // Only sample between gestures. The resource ledger and Chromium's coarse
  // JS heap reading have different scopes and should never be added together.
  const resources = () => ({
    ...resourceSnapshot?.(),
    renderDpr: state.dpr ?? null,
    reportedJsHeapBytes: performance.memory?.usedJSHeapSize ?? null,
  });
  const policy = rasterTrial.readPoliticalRenderPolicy({ scenarioId: state.activeScenarioId });
  const viewport = () => document.querySelector("g.viewport-layer")?.getAttribute("transform");
  const camera = () => {
    const { x, y, k } = state.zoomTransform;
    return { x, y, k };
  };
  const path = selector => document.querySelector(selector)?.getAttribute("d") || "";
  const metricNames = [
    "interactionHitResolvedPath", "interactionHitRankDuration", "interactionActionDuration",
    "fillPatchInputToFirstPixelMs", "politicalPatchOverlayPaint", "selectionShapeQueryMs",
    "drawScenarioWaterFillLayer",
    "gestureFrameLedger", "settleExactRefreshPhaseBreakdown",
    "zoomEndToChunkVisibleMs", "chunkLoadMs", "chunkMergeMs", "staleRefreshDiscardedCount",
    "postCommitReplayCount", "settleExactRefreshAbortBeforePaint",
  ];
  const metrics = () => state.renderPerfMetrics || {};
  const getIds = () => [...(state.devSelectionOrder || [])];
  const chunks = () => state.runtimeChunkLoadState || {};
  let active = null;

  function begin(kind) {
    const before = Object.fromEntries(metricNames.map(name => [name, metrics()[name]]));
    const startView = viewport();
    const startCountry = state.selectedInspectorCountryCode;
    const startHover = state.hoveredId;
    const startHoverPath = path("path.hovered-feature");
    const startHighlight = path("path.inspector-highlight");
    const startCamera = camera();
    const startColors = kind === "brush" ? api.editedFeatureColors() : null;
    const startWater = kind === "brush" ? { ...state.waterRegionOverrides } : null;
    const history = api.history();
    const first = {};
    const frames = [];
    const presentations = [];
    const wheel = [];
    const ledgers = [];
    let previousLedger = before.gestureFrameLedger;
    let previousView = startView;
    let previousCamera = startCamera;
    let unchangedView = 0;
    let overflow = false;
    let raf;
    let start = null;
    let end = null;
    const cameraGesture = kind === "zoom" || kind === "pan";
    const eventType = { zoom: "wheel", click: "click", hover: "pointermove" }[kind] || "pointerdown";
    const input = event => {
      if (start === null) {
        start = event.timeStamp;
        first.dispatch = performance.now();
      }
      if (event.type === "wheel") wheel.push({ time: event.timeStamp, view: viewport() });
      if (event.type !== "pointerdown") end = event.timeStamp;
    };
    const release = event => { if (start !== null) end = event.timeStamp; };
    globalThis.addEventListener(eventType, input, true);
    if (eventType === "pointerdown") globalThis.addEventListener("pointerup", release, true);

    function sample() {
      raf = requestAnimationFrame(sample);
      if (start === null) return;
      const time = performance.now();
      if (frames.length < 8192) frames.push(time);
      else overflow = true;
      if (cameraGesture) {
        const view = viewport();
        const current = camera();
        const changed = current.x !== previousCamera.x || current.y !== previousCamera.y || current.k !== previousCamera.k;
        if (changed && view === previousView) unchangedView++;
        if (view && view !== previousView) {
          first.feedback ??= time;
          if (presentations.length < 8192) presentations.push(time);
          const step = wheel.at(-1);
          if (step && view !== step.view) step.feedback ??= time;
        }
        previousCamera = current;
        previousView = view;
        const ledger = metrics().gestureFrameLedger;
        if (ledger && ledger !== previousLedger) {
          ledgers.push(ledger);
          previousLedger = ledger;
        }
      } else if (kind === "click") {
        const code = state.selectedInspectorCountryCode;
        if (code && code !== startCountry && state.devSelectedHit?.targetType === "land") {
          const d = path("path.inspector-highlight");
          if (d && d !== startHighlight && !state.inspectorOverlayDirty) first.feedback ??= time;
          if (document.querySelector("#countryNameOverride")?.dataset.code === code
            || document.querySelector(".country-select-row.is-selected")?.dataset.countryCode === code) {
            first.sidebar ??= time;
          }
        }
      } else if (kind === "hover") {
        const d = path("path.hovered-feature");
        if (state.hoveredId && state.hoveredId !== startHover && d && d !== startHoverPath) first.feedback ??= time;
      } else if (kind === "brush") {
        if (first.feedback != null) return;
        // Pre-instrumentation builds also publish the overlay draw count.
        for (const key of ["fillPatchInputToFirstPixelMs", "politicalPatchOverlayPaint"]) {
          const paint = metrics()[key];
          if (paint && paint !== before[key] && paint.inputLabel?.startsWith("brush-")
            && (paint.renderedCount > 0 || paint.renderedIdCount > 0)) {
            first.feedback = time;
            first.source = key;
            break;
          }
        }
      } else {
        if (path("g.selection-marquee-layer path")) first.feedback ??= time;
        if (end !== null && state.devSelectionOrder?.length && path("path.dev-selected-feature")) first.selection ??= time;
      }
    }
    raf = requestAnimationFrame(sample);

    function finish() {
      cancelAnimationFrame(raf);
      globalThis.removeEventListener(eventType, input, true);
      globalThis.removeEventListener("pointerup", release, true);
      const elapsed = (time, origin = start) => time == null || origin == null ? null : time - origin;
      const gaps = times => {
        const during = times.filter(t => t >= start && t <= end);
        return during.slice(1).map((t, i) => t - during[i]);
      };
      const fresh = Object.fromEntries(metricNames.map(name => {
        const entry = metrics()[name];
        return [name, entry && entry !== before[name] ? entry : null];
      }));
      const hit = fresh.interactionHitResolvedPath;
      // Event.timeStamp is monotonic. Older renderers store integer Date.now()
      // timestamps, with up to 1 ms of rounding at the origin.
      const at = hit?.resolvedAtMs ?? (hit?.recordedAt > 1e12
        ? hit.recordedAt - performance.timeOrigin : hit?.recordedAt);
      const hitMs = hit?.eventType === "click" && start != null && at >= start - 1 && at <= performance.now() + 1
        ? Math.max(0, at - start) : null;
      const ids = getIds();
      const colors = startColors && api.editedFeatureColors();
      const required = chunks().lastSelection?.requiredChunkIds || [];
      const ledger = fresh.gestureFrameLedger;
      if (ledger && ledger !== previousLedger) ledgers.push(ledger);
      return {
        kind, start, end, overflow, firstFeedbackMs: elapsed(first.feedback),
        dispatchDelayMs: elapsed(first.dispatch), inputMs: elapsed(end), settledMs: elapsed(performance.now(), end),
        hitMs, feedbackSource: first.source ?? null,
        selectionQueryMs: fresh.selectionShapeQueryMs?.durationMs ?? null,
        sidebarMs: elapsed(first.sidebar), releaseToSelectionMs: elapsed(first.selection, end),
        frameGapsMs: gaps(frames), presentationGapsMs: gaps(presentations), unchangedView,
        wheelFeedbackMs: wheel.map(step => elapsed(step.feedback, step.time)),
        ledgers, metrics: fresh, startCamera, camera: camera(),
        selectedId: state.devSelectedHit?.id || null, country: state.selectedInspectorCountryCode || null,
        hoveredId: state.hoveredId || null, ids, knownIds: ids.every(id => state.landIndex.has(id)),
        historyDelta: api.history().undo - history.undo, dirty: api.isDirty(),
        editedIds: colors ? Object.keys(colors).filter(id => colors[id] !== startColors[id]) : [],
        editedWaterIds: startWater ? Object.keys(state.waterRegionOverrides || {})
          .filter(id => state.waterRegionOverrides[id] !== startWater[id]) : [],
        required, missing: required.filter(id => !state.activeScenarioChunks?.payloadByChunkId?.[id]),
        scenarioId: state.activeScenarioId, backend: api.politicalBackend(), expectedBackend: policy.effectiveMode,
        resources: resources(),
      };
    }
    active = { finish, first, wheel, kind };
  }
  globalThis.__interactionSampler = {
    begin, finish: () => active.finish(), camera, resources,
    clearSelection: () => renderer.clearDevSelection(),
    get feedback() {
      return active?.first.feedback != null
        && (active.kind !== "click" || active.first.sidebar != null)
        && (!["rect", "lasso"].includes(active.kind) || active.first.selection != null);
    },
    get wheelCount() { return active?.wheel.length || 0; },
    get lastWheelPresented() { return active?.wheel.at(-1)?.feedback != null; },
    get phase() { return state.renderPhase; },
    get chunksPending() {
      const load = chunks();
      return !!load.pendingPostCommitRefresh || (load.lastSelection?.requiredChunkIds || [])
        .some(id => !!load.inFlightByChunkId?.[id]);
    },
  };
}
