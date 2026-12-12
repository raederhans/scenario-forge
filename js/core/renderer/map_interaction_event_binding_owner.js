export function createMapInteractionEventBindingOwner({
  getters = {},
  handlers = {},
  effects = {},
} = {}) {
  const activeTouchPointers = new Set();
  let touchNavigation = false;

  function isTouchPointer(event) {
    return event.pointerType === "touch" || event.pointerType === "pen";
  }

  function startTouchNavigation() {
    if (touchNavigation) return;
    touchNavigation = true;
    handlers.marquee?.cancel();
    handlers.cancelBrushSession();
    handlers.cancelPhysicalIntensitySession();
  }

  function shouldAllowTouchNavigation(event) {
    // D3 listens to TouchEvents, which can reach its filter before the
    // corresponding pointerdown. A new two-finger gesture has both touches.
    if (event?.touches?.length > 1) startTouchNavigation();
    return touchNavigation || (!handlers.marquee?.wantsTouch() && !getters.isTouchBrushEnabled());
  }

  function startMarquee(event) {
    if (!handlers.marquee?.down(event)) return false;
    handlers.handleMouseLeave();
    return true;
  }

  function handlePointerDown(event) {
    if (!isTouchPointer(event)) {
      effects.clearSuppressedClick?.();
      return handlers.handlePhysicalIntensityPointerDown(event) || startMarquee(event);
    }
    if (!activeTouchPointers.size && !touchNavigation) effects.clearSuppressedClick?.();
    activeTouchPointers.add(event.pointerId);
    if (activeTouchPointers.size > 1) {
      startTouchNavigation();
    }
    if (touchNavigation || !event.isPrimary || startMarquee(event)) return;
    if (getters.isTouchBrushEnabled()) handlers.handleBrushPointerDown(event);
  }

  function handlePointerMove(event) {
    if (event.pointerType === "mouse" && getters.hasMouseBrushDrag?.()) return handlers.handleBrushPointerMove(event);
    if (!isTouchPointer(event)) {
      return handlers.handlePhysicalIntensityPointerMove(event) || handlers.marquee?.move(event);
    }
  }

  function handleWindowPointerMove(event) {
    if (!isTouchPointer(event) || !activeTouchPointers.has(event.pointerId) || touchNavigation) return;
    if (handlers.marquee?.move(event)) return;
    if (getters.isTouchBrushEnabled()) handlers.handleBrushPointerMove(event);
  }

  function handlePointerEnd(event) {
    if (!isTouchPointer(event)) {
      return handlers.handlePhysicalIntensityPointerEnd(event) || handlers.marquee?.end(event);
    }
    if (!activeTouchPointers.has(event.pointerId)) return;
    if (!handlers.marquee?.end(event)) {
      handlers.handleBrushPointerEnd(event);
      handlers.handlePhysicalIntensityPointerEnd(event);
    }
    activeTouchPointers.delete(event.pointerId);
    if (!activeTouchPointers.size) touchNavigation = false;
  }

  function getInteractionRect() {
    return typeof getters.getInteractionRect === "function" ? getters.getInteractionRect() : null;
  }

  function getWindow() {
    return typeof getters.getWindow === "function" ? getters.getWindow() : null;
  }

  function getInteractionRectNode(interactionRect) {
    if (typeof getters.getInteractionRectNode === "function") {
      return getters.getInteractionRectNode();
    }
    return typeof interactionRect?.node === "function" ? interactionRect.node() : null;
  }

  function requireFunction(source, name) {
    const fn = source[name];
    if (typeof fn !== "function") {
      throw new Error(`Map interaction event binding owner requires ${name}.`);
    }
    return fn;
  }

  function bindWindowMouseUp() {
    if (activeTouchPointers.size) return;
    requireFunction(handlers, "flushSpecialZoneMembershipDragSession")();
    requireFunction(handlers, "flushBrushSession")();
  }

  function bindSidebarLayoutRefresh() {
    requireFunction(handlers, "handleResize")("sidebar-layout-refresh");
  }

  function bindEvents() {
    const interactionRect = getInteractionRect();
    if (!interactionRect) return false;
    if (typeof interactionRect.on !== "function") {
      throw new Error("Map interaction event binding owner requires interactionRect.on.");
    }

    const targetWindow = getWindow();
    if (typeof targetWindow?.addEventListener !== "function") {
      throw new Error("Map interaction event binding owner requires window.addEventListener.");
    }

    const handleMouseMove = requireFunction(handlers, "handleMouseMove");
    interactionRect.on("mousemove", event => {
      if (!handlers.marquee?.active) handleMouseMove(event);
    });
    interactionRect.on("pointerdown.fieldTool", handlePointerDown);
    if (handlers.marquee) {
      interactionRect.on("contextmenu.marquee", () => handlers.marquee.cancel());
      // Keep the gesture cancelable for D3 if a second finger joins after
      // the first move. A stationary finger still generates a normal click.
      interactionRect.on("touchmove.marquee", event => {
        if (handlers.marquee.active && event.cancelable) event.preventDefault();
      }, { passive: false });
    }
    interactionRect.on("pointermove.fieldTool", handlePointerMove);
    interactionRect.on("mousedown.brush", requireFunction(handlers, "handleBrushPointerDown"));
    interactionRect.on("mouseleave", requireFunction(handlers, "handleMouseLeave"));
    interactionRect.on("click", requireFunction(handlers, "mapClick"));
    interactionRect.on("dblclick", requireFunction(handlers, "mapDoubleClick"));

    targetWindow.addEventListener("mouseup", bindWindowMouseUp);
    targetWindow.addEventListener("pointermove", handleWindowPointerMove);
    targetWindow.addEventListener("pointerup", handlePointerEnd);
    targetWindow.addEventListener("pointercancel", handlePointerEnd);
    getInteractionRectNode(interactionRect)?.addEventListener?.(
      "lostpointercapture",
      event => {
        handlers.handlePhysicalIntensityPointerEnd(event);
        handlers.marquee?.cancel(event);
      },
    );
    if (handlers.marquee) {
      targetWindow.addEventListener("keydown", handlers.marquee.handleKeyDown, true);
      targetWindow.addEventListener("keyup", handlers.marquee.handleKeyUp, true);
      targetWindow.addEventListener("blur", () => {
        if (activeTouchPointers.size) startTouchNavigation();
        activeTouchPointers.clear();
        touchNavigation = false;
        handlers.marquee.reset();
      });
    }
    targetWindow.addEventListener("resize", requireFunction(handlers, "handleResize"));
    targetWindow.addEventListener("mapcreator:sidebar-layout-start", requireFunction(handlers, "handleSidebarLayoutStart"));
    targetWindow.addEventListener("mapcreator:sidebar-layout-refresh", bindSidebarLayoutRefresh);
    effects.bindMapContainerResizeObserver?.();
    effects.bindBrowserZoomObservers?.();
    const node = getInteractionRectNode(interactionRect);
    if (node?.style) node.style.touchAction = "none";
    return true;
  }

  return Object.freeze({
    bindEvents,
    shouldAllowTouchNavigation,
  });
}
