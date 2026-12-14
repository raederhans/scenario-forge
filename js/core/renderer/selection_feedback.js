import { scheduleAfterPaint } from "../after_paint.js";

// Only the SVG selection changed. Leave any unrelated, already queued map
// frame alone. If it runs first, it also clears the selection dirty flag.
export function createSelectionFeedback(state, {
  canDraw, draw, requestFull, refreshPanels, afterPaint = scheduleAfterPaint,
  frame = globalThis.requestAnimationFrame?.bind(globalThis),
}) {
  let overlay = null;
  let panels = null;
  function current(token) {
    return token && token.scene === state.sceneGeneration && token.id === state.activeScenarioId;
  }
  function snapshot() {
    return { scene: state.sceneGeneration, id: state.activeScenarioId };
  }
  return {
    request(reason) {
      if (!frame || !canDraw()) return requestFull(reason);
      if (current(overlay)) return true;
      const token = overlay = snapshot();
      frame(() => {
        if (overlay !== token) return;
        overlay = null;
        if (!current(token) || !state.devSelectionOverlayDirty) return;
        if (canDraw()) draw();
        else requestFull(reason);
      });
      return true;
    },
    refreshPanels() {
      if (current(panels)) return;
      const token = panels = snapshot();
      afterPaint(() => {
        if (panels !== token) return;
        panels = null;
        if (current(token)) refreshPanels();
      });
    },
  };
}
