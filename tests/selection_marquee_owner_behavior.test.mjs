import assert from "node:assert/strict";
import test from "node:test";
import { createMapInteractionEventBindingOwner } from "../js/core/renderer/map_interaction_event_binding_owner.js";
import { createSelectionMarqueeOwner } from "../js/core/renderer/selection_marquee_owner.js";

function setup(t, selectionShape = "rect") {
  const captures = new Set();
  const classes = new Set();
  const container = {
    classList: { toggle: (name, enabled) => enabled ? classes.add(name) : classes.delete(name) },
    focus() {},
  };
  const node = {
    hasPointerCapture: id => captures.has(id),
    setPointerCapture: id => captures.add(id),
    releasePointerCapture: id => captures.delete(id),
  };
  const path = { removed: false, attr(key, value) { this[key] = value; return this; }, remove() { this.removed = true; } };
  const frames = new Map();
  let nextFrame = 1;
  const originalAnimationFrame = globalThis.requestAnimationFrame;
  const originalCancelFrame = globalThis.cancelAnimationFrame;
  globalThis.requestAnimationFrame = fn => {
    const id = nextFrame++;
    frames.set(id, fn);
    return id;
  };
  globalThis.cancelAnimationFrame = id => frames.delete(id);
  t.after(() => {
    globalThis.requestAnimationFrame = originalAnimationFrame;
    globalThis.cancelAnimationFrame = originalCancelFrame;
  });
  const flush = () => {
    const callbacks = Array.from(frames.values());
    frames.clear();
    for (const callback of callbacks) callback();
  };
  const state = { currentTool: "select", zoomTransform: { x: 10, y: 20, k: 2 } };
  const territory = selectionShape == null ? null : { selectionShape };
  const queries = [], additions = [];
  let suppressedClicks = 0;
  const owner = createSelectionMarqueeOwner({
    state,
    surfaceHost: {
      getInteractionRect: () => ({ node: () => node }),
      getMapContainer: () => container,
      getSelectionMarqueeGroup: () => ({ append: () => path }),
    },
    getScreenPoint: ({ clientX, clientY }) => [clientX, clientY],
    isPointPickActive: () => false,
    getTerritoryInteraction: () => territory,
    query: shape => {
      queries.push(shape);
      return ["parcel"];
    },
    add: (ids, options) => additions.push({ ids, ...options }),
    warnIndexUnavailable: () => assert.fail("available index should not warn"),
    suppressNextClick: () => { suppressedClicks++; },
  });
  const pointer = (type, clientX, clientY, options) => ({
    type, clientX, clientY, pointerType: "mouse", pointerId: 1, button: 0,
    preventDefault() { this.defaultPrevented = true; },
    ...options,
  });
  return {
    owner, state, territory, pointer, path, flush, captures, classes, container, queries, additions, node,
    get suppressedClicks() { return suppressedClicks; },
  };
}

test("a plain rectangle drag previews in screen coordinates and adds projected parcels once", t => {
  const ctx = setup(t);
  const { owner, pointer, path } = ctx;
  const down = pointer("pointerdown", 30, 40);
  assert.equal(owner.down(down), true);
  assert.ok(down.defaultPrevented);
  assert.ok(owner.blocksZoom(pointer("wheel", 30, 40)));
  owner.move(pointer("pointermove", 70, 80));
  ctx.flush();
  assert.equal(path.d, "M30,40H70V80H30Z");
  owner.end(pointer("pointerup", 74, 82));
  assert.deepEqual(ctx.queries, [{ type: "rect", points: [[10, 10], [32, 31]] }]);
  assert.deepEqual(ctx.additions, [{ ids: ["parcel"], subtract: false }]);
  assert.ok(path.removed);
  assert.equal(ctx.captures.size, 0);
  assert.equal(ctx.suppressedClicks, 1);
});

function bind(ctx) {
  const listeners = new Map(), windowListeners = new Map();
  const noop = () => {};
  let hover = "existing parcel";
  const rect = { node: () => ctx.node, on: (type, fn) => listeners.set(type, fn) };
  const binding = createMapInteractionEventBindingOwner({
    getters: {
      getInteractionRect: () => rect,
      getWindow: () => ({ addEventListener: (name, fn) => windowListeners.set(name, fn) }),
      isTouchBrushEnabled: () => false,
    },
    handlers: {
      marquee: ctx.owner,
      handleMouseLeave: () => { hover = ""; },
      handleMouseMove: () => { hover = "hovered parcel"; },
      mapClick: noop, mapDoubleClick: noop, handleResize: noop, handleSidebarLayoutStart: noop,
      handlePhysicalIntensityPointerDown: noop, handlePhysicalIntensityPointerMove: noop,
      handlePhysicalIntensityPointerEnd: noop, cancelPhysicalIntensitySession: noop,
      cancelBrushSession: noop, handleBrushPointerDown: noop, handleBrushPointerEnd: noop,
    },
  });
  binding.bindEvents();
  const down = event => listeners.get("pointerdown.fieldTool")(event);
  const move = event => {
    listeners.get("pointermove.fieldTool")(event);
    windowListeners.get("pointermove")(event);
  };
  const end = event => windowListeners.get(event.type)(event);
  return { down, move, end, touchStart: count => binding.shouldAllowTouchNavigation({ touches: Array(count) }),
    touchMove: event => listeners.get("touchmove.marquee")(event),
    mouseMove: event => listeners.get("mousemove")(event), get hover() { return hover; },
  };
}

test("explicit mode draws a touch lasso and a pen rectangle from primary contacts", t => {
  const ctx = setup(t, "lasso");
  const input = bind(ctx);
  const touch = (type, x, y) => ctx.pointer(type, x, y, { pointerType: "touch", isPrimary: true });
  // Some touchstarts reach D3 before the corresponding PointerEvent.
  assert.equal(input.touchStart(1), false);
  input.down(touch("pointerdown", 30, 40));
  input.move(touch("pointermove", 90, 40));
  const move = { cancelable: true, preventDefault() { this.prevented = true; } };
  input.touchMove(move);
  assert.equal(move.prevented, true);
  input.touchMove({ cancelable: false, preventDefault: () => assert.fail("already claimed by the browser") });
  input.move(touch("pointermove", 70, 90));
  ctx.flush();
  assert.equal(ctx.path.d, "M30,40L90,40L70,90Z");
  input.end(touch("pointerup", 30, 40));
  assert.deepEqual(ctx.additions, [{ ids: ["parcel"], subtract: false }]);

  ctx.territory.selectionShape = "rect";
  const pen = (type, x, y) => ctx.pointer(type, x, y, { pointerType: "pen", isPrimary: true });
  input.down(pen("pointerdown", 30, 40));
  input.move(pen("pointermove", 90, 40));
  input.end(pen("pointerup", 70, 90));
  assert.deepEqual(ctx.queries.map(shape => shape.type), ["lasso", "rect"]);

  ctx.territory.selectionShape = "";
  assert.equal(input.touchStart(1), true);
  input.down(touch("pointerdown", 30, 40));
  input.touchMove({ cancelable: true, preventDefault: () => assert.fail("ordinary map navigation") });
  input.end(touch("pointerup", 70, 90));
  assert.equal(ctx.additions.length, 2);
});

for (const touchEventFirst of [true, false]) {
  test(`a second finger takes over when ${touchEventFirst ? "touchstart" : "pointerdown"} arrives first`, t => {
    const ctx = setup(t);
    const input = bind(ctx);
    const finger = (type, pointerId, x, y) => ctx.pointer(type, x, y, {
      pointerId, pointerType: "touch", isPrimary: pointerId === 1,
    });
    input.down(finger("pointerdown", 1, 30, 40));
    assert.equal(input.touchStart(1), false);
    input.move(finger("pointermove", 1, 60, 50));
    ctx.flush();
    assert.equal(ctx.path.removed, false);

    const second = finger("pointerdown", 2, 80, 80);
    if (touchEventFirst) {
      assert.equal(input.touchStart(2), true);
      assert.equal(ctx.path.removed, true);
      input.down(second);
    } else {
      input.down(second);
      assert.equal(ctx.path.removed, true);
      assert.equal(input.touchStart(2), true);
    }
    input.end(finger("pointerup", 2, 80, 80));
    assert.equal(input.touchStart(1), true);
    input.move(finger("pointermove", 1, 80, 80));
    input.end(finger("pointerup", 1, 80, 80));
    assert.deepEqual(ctx.additions, []);
    assert.equal(ctx.captures.size, 0);
    assert.equal(input.touchStart(1), false);
  });
}

test("a marquee clears the existing hover and resumes parcel hover after release", t => {
  const ctx = setup(t);
  const input = bind(ctx);
  assert.equal(input.hover, "existing parcel");
  input.down(ctx.pointer("pointerdown", 30, 40));
  assert.equal(input.hover, "");
  input.move(ctx.pointer("pointermove", 70, 80));
  input.mouseMove(ctx.pointer("mousemove", 70, 80));
  assert.equal(input.hover, "");
  input.end(ctx.pointer("pointerup", 70, 80));
  input.mouseMove(ctx.pointer("mousemove", 70, 80));
  assert.equal(input.hover, "hovered parcel");
});

test("Alt-lasso subtracts parcels, while a short press remains a regular map click", t => {
  const ctx = setup(t, "lasso");
  const { owner, pointer } = ctx;
  owner.down(pointer("pointerdown", 30, 40));
  owner.end(pointer("pointerup", 31, 40));
  assert.equal(ctx.suppressedClicks, 0);
  assert.deepEqual(ctx.additions, []);

  owner.down(pointer("pointerdown", 30, 40, { altKey: true }));
  owner.move(pointer("pointermove", 60, 40));
  owner.move(pointer("pointermove", 60, 60));
  ctx.flush();
  assert.equal(ctx.path.d, "M30,40L60,40L60,60Z");
  owner.end(pointer("pointerup", 30, 60));
  assert.deepEqual(ctx.queries, [{ type: "lasso", points: [[10, 10], [25, 10], [25, 20], [10, 20]] }]);
  assert.deepEqual(ctx.additions, [{ ids: ["parcel"], subtract: true }]);
});

test("the legacy modifier gestures still choose rectangle and lasso without territory tools", t => {
  const { owner, pointer, queries, additions } = setup(t, null);
  assert.equal(owner.down(pointer("pointerdown", 30, 40)), false);
  owner.down(pointer("pointerdown", 30, 40, { metaKey: true, altKey: true }));
  owner.end(pointer("pointerup", 60, 60));
  owner.down(pointer("pointerdown", 30, 40, { metaKey: true, shiftKey: true }));
  owner.move(pointer("pointermove", 60, 40));
  owner.end(pointer("pointerup", 60, 60));
  assert.deepEqual(queries.map(shape => shape.type), ["rect", "lasso"]);
  assert.deepEqual(additions.map(options => options.subtract), [false, false]);
});

test("Space lets the map navigate and releases that mode on keyup or blur", t => {
  const { owner, pointer, classes, container, additions } = setup(t);
  const space = { key: " ", target: container, preventDefault() { this.defaultPrevented = true; } };
  owner.down(pointer("pointerdown", 30, 40));
  owner.move(pointer("pointermove", 60, 60));
  owner.handleKeyDown(space);
  assert.ok(space.defaultPrevented);
  assert.ok(classes.has("territory-pan"));
  assert.equal(owner.down(pointer("pointerdown", 30, 40)), false);
  assert.equal(owner.blocksZoom(pointer("mousedown", 30, 40)), false);
  owner.handleKeyUp({ key: " " });
  assert.equal(classes.has("territory-pan"), false);
  assert.equal(owner.down(pointer("pointerdown", 30, 40)), true);

  owner.handleKeyDown({ ...space, defaultPrevented: false });
  owner.reset();
  assert.equal(classes.has("territory-pan"), false);
  assert.deepEqual(additions, []);
});

test("cancel, changing shapes, and readonly changes discard uncommitted selections", t => {
  const ctx = setup(t);
  const { owner, pointer, state, territory } = ctx;
  owner.down(pointer("pointerdown", 30, 40));
  owner.move(pointer("pointermove", 60, 60));
  assert.ok(owner.cancel());
  ctx.flush();
  assert.equal(owner.end(pointer("pointerup", 60, 60)), false);

  owner.down(pointer("pointerdown", 30, 40));
  territory.selectionShape = "lasso";
  owner.end(pointer("pointerup", 60, 60));
  assert.equal(ctx.captures.size, 0);

  owner.down(pointer("pointerdown", 30, 40));
  state.startupReadonly = true;
  owner.end(pointer("pointerup", 60, 60));
  assert.equal(owner.down(pointer("pointerdown", 30, 40)), false);
  state.startupReadonly = false;
  owner.down(pointer("pointerdown", 30, 40));
  state.zoomTransform = { ...state.zoomTransform, x: 120 };
  owner.end(pointer("pointerup", 60, 60));
  territory.sampling = true;
  assert.equal(owner.down(pointer("pointerdown", 30, 40, { metaKey: true })), false);
  assert.deepEqual(ctx.queries, []);
});
