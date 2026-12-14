import { createGlobeCamera, GLOBE_DIAMETER_RATIO } from "./globe_camera.js";
import { createGlobePicker } from "./globe_picking.js";
import { createGlobeAnnotations } from "./globe_annotations.js";
import { pageResourceBudget } from "../runtime_resource_budget.js";

// Project a single equirectangular bake. Match globeCoordinates' front
// hemisphere, including longitude wrapping and rotation through the poles.
// The inner loop deliberately allocates no per-pixel arrays.
export function projectCanvasGlobe(texture, image, matrix, radius, width, height) {
  const src = texture.data, dest = image.data;
  const tw = texture.width, th = texture.height;
  const sx = width / image.width / radius, sy = height / image.height / radius;
  const lonScale = tw / (2 * Math.PI), latScale = th / Math.PI;
  dest.fill(0);
  for (let y = 0; y < image.height; y++) {
    const v = (image.height / 2 - y - .5) * sy;
    const d = 1 - v * v;
    if (d <= 0) continue;
    const half = Math.sqrt(d) / sx;
    const start = Math.max(0, Math.ceil(image.width / 2 - .5 - half));
    const end = Math.min(image.width, Math.floor(image.width / 2 - .5 + half) + 1);
    for (let x = start; x < end; x++) {
      const u = (x + .5 - image.width / 2) * sx;
      const w = Math.sqrt(Math.max(0, d - u * u));
      const east = matrix[0] * u + matrix[3] * v + matrix[6] * w;
      const north = matrix[1] * u + matrix[4] * v + matrix[7] * w;
      const front = matrix[2] * u + matrix[5] * v + matrix[8] * w;
      const col = Math.floor(tw / 2 + Math.atan2(east, front) * lonScale) % tw;
      const row = Math.min(th - 1, Math.max(0,
        Math.floor(th / 2 - Math.asin(Math.max(-1, Math.min(1, north))) * latScale)));
      const i = 4 * (row * tw + col), j = 4 * (y * image.width + x);
      const shade = 1 - .26 * (1 - w) ** 2;
      dest[j] = src[i] * shade;
      dest[j + 1] = src[i + 1] * shade;
      dest[j + 2] = src[i + 2] * shade;
      dest[j + 3] = 255;
    }
  }
}

export function createCanvasGlobeView(canvas, { snapshot, overlay, surface, onZoom, onHover, onPick, onError }) {
  const win = canvas.ownerDocument.defaultView;
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("Canvas 2D unavailable");
  const texture = surface.getContext("2d").getImageData(0, 0, surface.width, surface.height);
  const picker = createGlobePicker(snapshot);
  const camera = createGlobeCamera(snapshot.center);
  const annotations = createGlobeAnnotations(overlay, snapshot.annotations);
  const matrix = new Float64Array(9);
  const resource = Symbol("canvas-globe");
  const controller = new AbortController();
  const { signal } = controller;
  let image, scene, frame = null, settle, pointer, hover, observer;
  let moving = false, labels = !overlay.hidden, dirty = true;
  function schedule() {
    if (frame === null && !signal.aborted) frame = win.requestAnimationFrame(draw);
  }
  function redraw() {
    dirty = true;
    schedule();
  }
  function draw() {
    frame = null;
    if (signal.aborted) return;
    try {
      if (dirty) {
        const width = canvas.clientWidth, height = canvas.clientHeight;
        if (!width || !height) return;
        const radius = Math.min(width, height) * GLOBE_DIAMETER_RATIO * camera.zoom / 2;
        const scale = Math.min(1, Math.sqrt((moving ? 120000 : 720000) / (width * height)));
        const w = Math.max(1, Math.floor(width * scale)), h = Math.max(1, Math.floor(height * scale));
        if (!image || image.width !== w || image.height !== h) {
          canvas.width = w;
          canvas.height = h;
          image = ctx.createImageData(w, h);
        }
        scene = { width, height, radius, matrix: camera.writeMatrix(matrix) };
        projectCanvasGlobe(texture, image, matrix, radius, width, height);
        ctx.putImageData(image, 0, 0);
        overlay.hidden = moving || !labels;
        if (!overlay.hidden) annotations.draw(matrix, width, height, radius, camera.zoom, w, h, { transport: false });
        pageResourceBudget.update(resource, { bitmaps: texture.data.byteLength + image.data.byteLength * 2
          + overlay.width * overlay.height * 4 });
        dirty = false;
      }
      if (hover && !moving && !pointer) {
        const { x, y } = hover;
        hover = null;
        onHover(picker.pick(x, y, scene, annotations), { x, y });
      }
    } catch (error) { onError(error); }
  }
  function clearHover() {
    hover = null;
    onHover(null);
  }
  function move() {
    moving = true;
    clearHover();
    win.clearTimeout(settle);
    settle = win.setTimeout(() => { moving = false; redraw(); }, 140);
    redraw();
  }
  function zoomBy(factor, anchor) {
    if (!camera.zoomBy(factor, anchor)) return;
    onZoom(camera.zoom);
    move();
  }
  function reset() {
    camera.reset();
    onZoom(camera.zoom);
    clearHover();
    moving = false;
    win.clearTimeout(settle);
    redraw();
  }
  function local(event) {
    const rect = canvas.getBoundingClientRect();
    return { x: event.clientX - rect.left, y: event.clientY - rect.top };
  }
  function unit({ x, y }) {
    const width = canvas.clientWidth, height = canvas.clientHeight;
    const r = Math.min(width, height) * GLOBE_DIAMETER_RATIO * camera.zoom / 2;
    return [(x - width / 2) / r, (height / 2 - y) / r];
  }
  function drag(point) {
    if (!pointer.dragging && Math.hypot(point.x - pointer.last.x, point.y - pointer.last.y) < 4) return;
    pointer.dragging = true;
    if (camera.drag(unit(pointer.last), unit(point))) move();
    pointer.last = point;
  }
  canvas.addEventListener("pointerdown", event => {
    if (event.button !== 0 || pointer || !scene) return;
    clearHover();
    canvas.focus({ preventScroll: true });
    canvas.setPointerCapture(event.pointerId);
    pointer = { id: event.pointerId, last: local(event) };
  }, { signal });
  canvas.addEventListener("pointermove", event => {
    if (pointer) {
      if (pointer.id === event.pointerId) drag(local(event));
    } else {
      hover = local(event);
      schedule();
    }
  }, { signal });
  canvas.addEventListener("pointerleave", clearHover, { signal });
  for (const type of ["pointerup", "pointercancel", "lostpointercapture"]) {
    canvas.addEventListener(type, event => {
      if (event.pointerId !== pointer?.id) return;
      const point = local(event);
      if (type === "pointerup") drag(point);
      const clicked = type === "pointerup" && !pointer.dragging;
      pointer = null;
      if (clicked) onPick(picker.pick(point.x, point.y, scene, annotations));
    }, { signal });
  }
  canvas.addEventListener("wheel", event => {
    if (event.ctrlKey || event.metaKey) return;
    event.preventDefault();
    const pixels = event.deltaY * (event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? canvas.clientHeight : 1);
    zoomBy(Math.exp(-Math.max(-240, Math.min(240, pixels)) * .002), unit(local(event)));
  }, { passive: false, signal });
  canvas.addEventListener("keydown", event => {
    if (event.altKey || event.ctrlKey || event.metaKey) return;
    const step = 12 / camera.zoom;
    switch (event.key) {
      case "ArrowLeft": camera.nudge(-step, 0); move(); break;
      case "ArrowRight": camera.nudge(step, 0); move(); break;
      case "ArrowUp": camera.nudge(0, step); move(); break;
      case "ArrowDown": camera.nudge(0, -step); move(); break;
      case "=": case "+": zoomBy(1.25); break;
      case "-": zoomBy(.8); break;
      case "Home": reset(); break;
      default: return;
    }
    event.preventDefault();
  }, { signal });
  win.addEventListener("resize", redraw, { signal });
  if (win.ResizeObserver) {
    observer = new win.ResizeObserver(redraw);
    observer.observe(canvas);
  }
  onZoom(camera.zoom);
  redraw();
  return {
    reset, zoomBy,
    setLayerVisible(key, visible) {
      if (key === "labels") { labels = visible; redraw(); }
    },
    dispose() {
      controller.abort();
      observer?.disconnect();
      win.clearTimeout(settle);
      if (frame !== null) win.cancelAnimationFrame(frame);
      annotations.dispose();
      canvas.width = canvas.height = 0;
      pageResourceBudget.release(resource);
    },
  };
}
