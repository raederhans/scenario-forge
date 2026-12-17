import assert from "node:assert/strict";
import test from "node:test";
import { createViewportResizeLifecycleOwner } from "../js/core/renderer/viewport_resize_lifecycle_owner.js";
import { createSidebarLayoutController } from "../js/ui/sidebar/sidebar_layout_controller.js";

test("a delayed resize checks the same rounded viewport that the canvas uses", () => {
  const state = { width: 1000, height: 700 };
  const rect = { width: 1000.3, height: 699.8 };
  const container = { getBoundingClientRect: () => rect };
  const calls = [];
  let timer, notify;
  const view = {
    setTimeout(callback) { timer = callback; return 1; },
    clearTimeout() { timer = null; },
    ResizeObserver: class {
      constructor(callback) { notify = callback; }
      observe() {}
      disconnect() {}
    },
  };
  const owner = createViewportResizeLifecycleOwner({
    state, getters: { getGlobal: () => view, getMapContainer: () => container },
    effects: {
      setRenderPhaseInteracting: () => calls.push("interacting"),
      setCanvasSize() { state.width = Math.round(rect.width); return true; },
      render: () => calls.push("draw"),
      scheduleRenderPhaseIdle: () => calls.push("settle"),
    },
  });
  owner.bindMapContainerResizeObserver();
  notify([{ contentRect: { width: 998, height: 698 } }]);
  timer();
  assert.deepEqual(calls, []);
  rect.width = 850;
  notify([{ contentRect: { width: 848, height: 698 } }]);
  timer();
  assert.equal(state.width, 850);
  assert.deepEqual(calls, ["interacting", "draw", "settle"]);
  owner.dispose();
});

test("restoring unchanged sidebars does not start a camera interaction", t => {
  const classes = new Set();
  const events = [];
  let refresh;
  const globals = {
    document: {
      body: { classList: {
        contains: name => classes.has(name),
        toggle(name, active) { if (active) classes.add(name); else classes.delete(name); },
      } },
      getElementById: () => null, querySelectorAll: () => [],
    },
    localStorage: { getItem: () => null, setItem() {} },
    innerWidth: 1536,
    requestAnimationFrame: () => 1, cancelAnimationFrame() {},
    setTimeout(callback) { refresh = callback; return 1; },
    dispatchEvent: event => events.push(event.type),
  };
  for (const [name, value] of Object.entries(globals)) {
    const old = Object.getOwnPropertyDescriptor(globalThis, name);
    t.after(() => {
      if (old) Object.defineProperty(globalThis, name, old);
      else delete globalThis[name];
    });
    Object.defineProperty(globalThis, name, { configurable: true, value });
  }
  const layout = createSidebarLayoutController({ runtimeState: {}, t: text => text });
  layout.restoreCollapsedState();
  layout.setRightSidebarCollapsed(false);
  assert.deepEqual(events, []);
  layout.setRightSidebarCollapsed(true);
  layout.setRightSidebarCollapsed(true);
  refresh();
  assert.deepEqual(events, ["mapcreator:sidebar-layout-start", "mapcreator:sidebar-layout-refresh"]);
  assert.equal(classes.has("right-sidebar-collapsed"), true);
});
