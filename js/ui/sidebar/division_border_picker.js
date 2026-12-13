import { setDivisionBorderPickingHandlers } from "../../core/map_renderer/public.js";
import { setDivisionEditor } from "../../core/divisions/actions.js";
import { closestPointOnBorder, closestPointOnBorderPath, sliceBorderPath } from "../../core/divisions/front_border_geometry.js";
import { requestRender } from "../../core/render_boundary.js";
import { patchStrategicOverlayEditorState, setStrategicOverlayDirtyState } from "../../core/state/actions/strategic_overlay_actions.js";

export function createDivisionBorderPicker({ state, onNeighbor, onStatus, onSave }) {
  let session = null;
  let frame = 0;
  let pendingPoint = null;

  function valid() {
    return session && session.editor === state.divisionEditor && state.divisionEditor.active
      && state.divisionEditor.borderPicking && state.divisionEditor.nationTag === session.nationTag
      && state.activeScenarioId === session.scenarioId && !state.startupReadonly && !state.scenarioApplyInFlight;
  }

  function status() {
    return session ? { count: session.paths.length, started: !!session.start } : null;
  }

  function pathsFor(neighbor) {
    if (!session.traced.has(neighbor)) {
      session.traced.set(neighbor, session.borders.traceBorder(state, session.nationTag, neighbor));
    }
    return session.traced.get(neighbor);
  }

  function locate(point) {
    if (!point) return null;
    const radius = Math.max(4, Math.min(180, 420 / (state.zoomTransform?.k || 1)));
    const { start, nationTag, borders } = session;
    const neighbor = session.neighbor || session.initialNeighbor;
    if (start) {
      const hit = closestPointOnBorderPath(start.path, point, radius);
      return hit ? { ...hit, path: start.path, neighbor } : null;
    }
    const preferredPaths = neighbor ? pathsFor(neighbor) : [];
    const preferred = closestPointOnBorder(preferredPaths, point, radius);
    const closest = !session.neighbor && borders.closestBorderNeighbor(state, nationTag, point, preferred?.distanceKm ?? radius);
    if (closest && closest.neighborTag !== neighbor) {
      const paths = pathsFor(closest.neighborTag);
      const hit = closestPointOnBorder(paths, point, radius);
      if (hit && (!preferred || hit.distanceKm < preferred.distanceKm)) {
        return { ...hit, path: paths[hit.pathIndex], neighbor: closest.neighborTag };
      }
    }
    return preferred ? { ...preferred, path: preferredPaths[preferred.pathIndex], neighbor } : null;
  }

  function render(hit, notify = false) {
    if (!valid()) return;
    const { start, paths } = session;
    const hoverPoints = hit ? (start ? sliceBorderPath(start.path, start, hit) : hit.path) : [];
    const endpoints = [...(start ? [start.point] : []), ...(hit ? [hit.point] : [])];
    const preview = { kind: "border", points: paths[0] || [], additionalPaths: paths.slice(1), hoverPoints, endpoints };
    if (notify) {
      setDivisionEditor({ preview });
      return;
    }
    patchStrategicOverlayEditorState(state, "divisionEditor", { preview });
    setStrategicOverlayDirtyState(state, "unitCountersDirty");
    requestRender("division-border-picking");
  }

  function move(point) {
    if (!valid()) return;
    pendingPoint = point;
    if (!frame) frame = requestAnimationFrame(() => {
      frame = 0;
      if (valid()) render(locate(pendingPoint));
    });
  }

  function clearFrame() {
    if (frame) cancelAnimationFrame(frame);
    frame = 0;
    pendingPoint = null;
  }

  function leave() {
    clearFrame();
    render(null);
  }

  function pick(point) {
    if (!valid()) return;
    clearFrame();
    const hit = locate(point);
    if (!hit) return;
    if (session.start) {
      const path = sliceBorderPath(session.start.path, session.start, hit);
      if (path.length < 2) return;
      session.paths.push(path);
      session.start = null;
    } else {
      session.neighbor = hit.neighbor;
      session.start = hit;
      onNeighbor(hit.neighbor);
    }
    render(null, true);
    onStatus(status());
  }

  function cancel() {
    if (!session) return;
    const wasActive = session.editor === state.divisionEditor && state.divisionEditor.borderPicking;
    session = null;
    setDivisionBorderPickingHandlers(null);
    clearFrame();
    if (wasActive) setDivisionEditor({ borderPicking: false });
    onStatus(null);
  }

  function start(borders, initialNeighbor, initialPaths) {
    if (!borders || session || !state.divisionEditor.active) return;
    session = {
      editor: state.divisionEditor, nationTag: state.divisionEditor.nationTag, scenarioId: state.activeScenarioId,
      borders, initialNeighbor, neighbor: "", start: null, paths: [], traced: new Map([[initialNeighbor, initialPaths]]),
    };
    setDivisionBorderPickingHandlers({ move, pick, leave, cancel });
    setDivisionEditor({ borderPicking: true });
    onStatus(status());
  }

  function undo() {
    if (!valid()) return;
    if (session.start) session.start = null;
    else session.paths.pop();
    if (!session.paths.length) session.neighbor = "";
    clearFrame();
    render(null, true);
    onStatus(status());
  }

  function save() {
    if (!valid() || !session.paths.length || session.start) return;
    const { neighbor, paths } = session;
    cancel();
    onSave(paths, neighbor);
  }

  function validate() {
    if (session && !valid()) cancel();
  }

  return { start, status, cancel, undo, save, validate };
}
