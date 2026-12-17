import { COPY, readLanguagePreference, persistLanguagePreference } from "./i18n.js";
import { initGlobe, bindGlobeLinks } from "./globe.js";

const SVG_NS = "http://www.w3.org/2000/svg";
const stacked = matchMedia("(max-width: 800px), (max-width: 1100px) and (orientation: portrait)");
const reducedMotion = matchMedia("(prefers-reduced-motion: reduce)").matches;

const clamp01 = (value) => Math.min(1, Math.max(0, value));
const smooth = (t) => t * t * (3 - 2 * t);
const easeInOut = (t) => (t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2);
const hexToRgb = (hex) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));
const lerpRgb = (a, b, t) => a.map((v, i) => v + (b[i] - v) * t);
const rgbString = (rgb) => `rgb(${rgb.map(Math.round).join(",")})`;
const svgEl = (name, attributes = {}) => {
  const node = document.createElementNS(SVG_NS, name);
  for (const [key, value] of Object.entries(attributes)) node.setAttribute(key, value);
  return node;
};
// Replacing a text node, even with the same text, invalidates layout; skip unchanged writes.
const setText = (node, text) => {
  if (node.textContent !== text) node.textContent = text;
};
const boxesOverlap = (a, b) => a.x < b.r && a.r > b.x && a.y < b.b && a.b > b.y;
const toBox = (rect, padX, padY) => ({ x: rect.left - padX, y: rect.top - padY, r: rect.right + padX, b: rect.bottom + padY });

/* ---------- Language ---------- */

let language = readLanguagePreference();
const copy = () => COPY[language];

function applyLanguage(next) {
  language = next;
  const strings = copy();
  document.documentElement.lang = next === "zh" ? "zh-CN" : "en";
  for (const node of document.querySelectorAll("[data-i18n]")) node.textContent = strings[node.dataset.i18n];
  for (const node of document.querySelectorAll("[data-i18n-aria-label]")) node.setAttribute("aria-label", strings[node.dataset.i18nAriaLabel]);
  for (const node of document.querySelectorAll("[data-i18n-alt]")) node.setAttribute("alt", strings[node.dataset.i18nAlt]);

  document.title = strings.metaTitle;
  document.querySelector('meta[name="description"]')?.setAttribute("content", strings.metaDescription);
  persistLanguagePreference(next);
  document.dispatchEvent(new Event("landing:language"));
}

/* ---------- The map stage ---------- */

const PAINT_COLOURS = ["#de5849", "#f2986d", "#e7b654", "#88ae72", "#4fb5ad", "#527fca", "#a47abe", "#efe4c8"];
const BLANK_RGB = hexToRgb("#8d998f");
const PAPER_RGB = hexToRgb("#ece3cf");
const INK_RGB = hexToRgb("#141c19");
const WORLD_STATE = { blank: null, modern: 3, 1936: 0, 1939: 1, 1962: 2, rcw: null };
// Width of the recolour sweep line, in viewBox units.
const FRONT_WIDTH = 120;
// Timed effects stay well under the time a reader takes to scroll through a chapter,
// so a change has landed before the next one starts.
const TIMING = { recolour: 800, recolourFromHistory: 700, style: 700, paint: 450, reset: 600, reveal: 1300, settle: 950 };

// Camera per chapter: a pan in viewBox units, never a zoom. A pure translation is
// composited on the GPU; animating scale re-rasterized the whole map every frame.
const CAMERAS = {
  history: { x: 115, y: 0 },
  edit: { x: 60, y: 20 },
  context: { x: 15, y: 10 },
  worlds: { x: 110, y: 0 },
};

function initStage(data) {
  const story = document.querySelector("[data-story]");
  const stage = story.querySelector("[data-stage]");
  const svg = stage.querySelector("[data-map]");
  const lens = stage.querySelector("[data-lens]");
  svg.querySelector("[data-coast]").setAttribute("d", data.coast);

  // Fills live on a canvas: recolouring 150 Path2D shapes per frame is cheap, while
  // changing SVG fill attributes restyles and repaints the whole SVG each frame.
  const canvas = stage.querySelector("[data-fills]");
  const context2d = canvas.getContext("2d");
  const graticule = new Path2D(data.graticule);
  const atoms = data.atoms.map((atom) => {
    const colors = atom.c.map(hexToRgb);
    return { path: new Path2D(atom.d), x: atom.x, tag: atom.o[0], colors, shown: colors[0].slice(), from: colors[0], to: colors[0] };
  });
  const fit = { k: 1, ox: 0, oy: 0, scale: 1 };
  function sizeCanvas() {
    const width = lens.clientWidth;
    const height = lens.clientHeight;
    fit.scale = Math.min(devicePixelRatio || 1, 2);
    fit.k = Math.max(width / data.width, height / data.height);
    fit.ox = (width - data.width * fit.k) / 2;
    fit.oy = (height - data.height * fit.k) / 2;
    placeFront();
    canvas.width = Math.round(width * fit.scale);
    canvas.height = Math.round(height * fit.scale);
    drawFills();
  }
  let drawQueued = false;
  // While colours are moving, the seam-hiding stroke is skipped: stroking 150 complex
  // shapes doubled the canvas cost per frame, and hairline seams are invisible in motion.
  let inMotion = false;
  let motionSettle = 0;
  function markMotion() {
    inMotion = true;
    clearTimeout(motionSettle);
    motionSettle = setTimeout(() => {
      inMotion = false;
      queueDraw();
    }, 160);
  }
  function drawFills() {
    drawQueued = false;
    const { k, ox, oy, scale } = fit;
    context2d.setTransform(1, 0, 0, 1, 0, 0);
    context2d.clearRect(0, 0, canvas.width, canvas.height);
    context2d.setTransform(k * scale, 0, 0, k * scale, ox * scale, oy * scale);
    context2d.lineJoin = "round";
    context2d.lineWidth = 0.6 / k;
    context2d.strokeStyle = "rgba(224, 166, 106, .16)";
    context2d.stroke(graticule);
    // At least ~1.2 device pixels: a thinner stroke leaves the anti-aliased seam showing.
    context2d.lineWidth = Math.max(0.5, 1.2 / (k * scale));
    for (const atom of atoms) {
      const color = rgbString(atom.shown);
      context2d.fillStyle = color;
      context2d.strokeStyle = color;
      context2d.fill(atom.path);
      if (!inMotion) context2d.stroke(atom.path);
    }
  }
  const queueDraw = () => {
    if (drawQueued) return;
    // A covered map still needs its final colours before the page scrolls.
    // During a globe transition only the visible renderer has to animate.
    if (inMotion && story.dataset.mode === "history" && story.dataset.projection === "globe") return;
    drawQueued = true;
    requestAnimationFrame(drawFills);
  };
  // Viewport point -> map viewBox point, through the lens transform.
  function atomAt(clientX, clientY) {
    const rect = canvas.getBoundingClientRect();
    const x = ((clientX - rect.left) / rect.width) * lens.clientWidth;
    const y = ((clientY - rect.top) / rect.height) * lens.clientHeight;
    const vx = (x - fit.ox) / fit.k;
    const vy = (y - fit.oy) / fit.k;
    context2d.setTransform(1, 0, 0, 1, 0, 0);
    for (let index = atoms.length - 1; index >= 0; index -= 1) {
      if (context2d.isPointInPath(atoms[index].path, vx, vy)) return atoms[index];
    }
    return null;
  }
  // Every group whose opacity moves on its own gets its own SVG, and so its own
  // compositor layer: fading one never repaints the thousands of paths around it.
  function layerSvg(className, before = null) {
    const layer = svgEl("svg", {
      class: `stage__map stage__layer ${className}`,
      viewBox: svg.getAttribute("viewBox"),
      preserveAspectRatio: svg.getAttribute("preserveAspectRatio"),
      "aria-hidden": "true",
    });
    return lens.insertBefore(layer, before);
  }
  const atlantropa = layerSvg("map-atlantropa", svg);
  // Atlantropa: the lowered sea is the page's own sea, shoals keep their own look and
  // reclaimed land takes its 1962 owner's colour. The coast moves with it.
  if (data.atlantropa.shoal) atlantropa.append(svgEl("path", { class: "shoal", "fill-rule": "evenodd", d: data.atlantropa.shoal }));
  for (const land of data.atlantropa.land) {
    atlantropa.append(svgEl("path", { class: "land", "fill-rule": "evenodd", d: land.d, fill: land.c, stroke: land.c }));
  }
  atlantropa.append(svgEl("path", { class: "map-coast", d: data.atlantropa.coast }));
  const oldCoast = layerSvg("map-old-coast");
  oldCoast.append(svgEl("path", { class: "map-coast", d: data.atlantropa.old_coast }));
  const borderLayers = data.borders.map((d) => {
    const layer = layerSvg("map-borders");
    layer.append(svgEl("path", { d }));
    return layer;
  });
  const railGroup = layerSvg("map-rail");
  // SVG elements have no `hidden` property; the attribute itself has to be toggled.
  railGroup.setAttribute("hidden", "");
  // Rail arrives as compound paths, main lines first; each draws in along its own length.
  const railPaths = data.rail.map((d, index) => {
    const path = svgEl("path", { d, pathLength: "1", "stroke-dasharray": "1", "stroke-dashoffset": "1" });
    path.style.strokeWidth = Math.max(0.5, 1.5 - index * 0.09).toFixed(2);
    return railGroup.appendChild(path);
  });
  // The sweep line is an HTML layer moved by transform, not an SVG rect: moving the
  // rect invalidated the whole map SVG on every frame of every recolour.
  const front = lens.appendChild(Object.assign(document.createElement("div"), { className: "stage__front" }));
  front.dataset.front = "";
  let frontShown = false;
  // The sweep's left edge in viewBox units; kept so a resize can re-place it.
  let frontX = 0;
  function placeFront() {
    front.style.width = `${(FRONT_WIDTH * fit.k).toFixed(1)}px`;
    front.style.transform = `translate3d(${(fit.ox + frontX * fit.k).toFixed(1)}px, 0, 0)`;
  }
  // x is the sweep's left edge in viewBox units; FRONT_WIDTH units wide.
  function setFront(x, opacity) {
    if (opacity <= 0) {
      if (frontShown) front.style.opacity = "0";
      frontShown = false;
      return;
    }
    frontShown = true;
    frontX = x;
    front.style.opacity = opacity.toFixed(3);
    placeFront();
  }
  const labelLayers = data.labels.map((labels) => {
    const layer = layerSvg("map-labels");
    for (const label of labels) {
      const text = svgEl("text", { x: label.x, y: label.y, "font-size": (label.s * 0.7).toFixed(1) });
      Object.assign(text.dataset, { en: label.t, zh: label.z });
      layer.append(text);
    }
    return layer;
  });
  const cityGroup = layerSvg("map-cities");
  cityGroup.setAttribute("hidden", "");
  const cities = data.cities.map((city, index) => {
    const group = svgEl("g", { opacity: "0" });
    const radius = 1.6 + Math.sqrt(city.p / 1e6) * 1.4;
    group.append(svgEl("circle", { class: "halo", cx: city.x, cy: city.y, r: (radius * 3.2).toFixed(1) }));
    group.append(svgEl("circle", { cx: city.x, cy: city.y, r: radius.toFixed(1) }));
    const text = svgEl("text", { x: city.x + radius + 4, y: city.y + 3 });
    Object.assign(text.dataset, { en: city.n, zh: city.z });
    if (index < 18) group.append(text);
    return cityGroup.appendChild(group);
  });

  const family = stage.querySelector("[data-state-family]");
  const date = stage.querySelector("[data-state-date]");
  const tip = stage.querySelector("[data-paint-tip]");

  const view = { mode: "history", position: 0, style: "game", world: "1936" };
  const painted = new Map();
  const paintHistory = [];
  const redoHistory = [];

  /* Colours: history interpolates directly; every other change sweeps west to east. */
  function styled(rgb) {
    if (view.style === "atlas") return lerpRgb(rgb, PAPER_RGB, 0.42);
    if (view.style === "ink") return lerpRgb(INK_RGB, rgb, 0.24);
    return rgb;
  }
  function targetRgb(atom) {
    switch (view.mode) {
      case "edit":
        return styled(painted.has(atom.tag) ? hexToRgb(painted.get(atom.tag)) : atom.colors[0]);
      case "context":
        return lerpRgb(INK_RGB, atom.colors[0], 0.3);
      default: {
        const state = WORLD_STATE[view.world];
        return state === null ? BLANK_RGB : atom.colors[state];
      }
    }
  }
  function paintAtom(atom, rgb) {
    atom.shown = rgb;
    queueDraw();
  }

  let sweep = null;
  function retarget(duration = TIMING.recolour) {
    for (const atom of atoms) {
      atom.from = atom.shown;
      atom.to = targetRgb(atom);
    }
    if (reducedMotion || duration === 0) {
      inMotion = false;
      atoms.forEach((atom) => paintAtom(atom, atom.to));
      setFront(0, 0);
      sweep = null;
      return;
    }
    const start = performance.now();
    const token = (sweep = {});
    const step = (now) => {
      if (sweep !== token) return;
      const t = clamp01((now - start) / duration);
      inMotion = t < 1;
      for (const atom of atoms) paintAtom(atom, lerpRgb(atom.from, atom.to, smooth(clamp01((t - atom.x * 0.3) / 0.7))));
      setFront(((t - 0.35) / 0.3) * data.width - FRONT_WIDTH / 2, t < 1 && view.mode === "worlds" ? Math.sin(Math.PI * t) : 0);
      if (t < 1) requestAnimationFrame(step);
      else sweep = null;
    };
    requestAnimationFrame(step);
  }

  function renderHistory() {
    const segment = Math.min(Math.floor(view.position), 1);
    const f = view.position - segment;
    // Seams are re-stroked once the scrubber stops, even between two dated stops.
    if (f > 0.001 && f < 0.999) markMotion();
    else inMotion = false;
    for (const atom of atoms) {
      const local = smooth(clamp01((f - atom.x * 0.35) / 0.65));
      paintAtom(atom, lerpRgb(atom.colors[segment], atom.colors[segment + 1], local));
    }
    setFront(((f - 0.325) / 0.35) * data.width - FRONT_WIDTH / 2, f > 0.001 && f < 0.999 ? Math.sin(Math.PI * f) : 0);
  }

  /* Borders, labels, Atlantropa, rail and cities follow the visible state. */
  function stateWeights() {
    if (view.mode === "history") return [0, 1, 2, 3].map((index) => clamp01(1 - Math.abs(view.position - index) * 1.4));
    if (view.mode === "worlds") {
      const state = WORLD_STATE[view.world];
      return [0, 1, 2, 3].map((index) => (index === state ? 1 : 0));
    }
    return [1, 0, 0, 0];
  }
  // A layer at zero is also hidden, so the compositor stops drawing it (the CSS keeps
  // it visible until its fade-out has finished).
  function fadeLayer(layer, opacity) {
    layer.style.opacity = opacity.toFixed(3);
    layer.style.visibility = opacity > 0 ? "visible" : "hidden";
  }
  function renderOverlays() {
    const weights = stateWeights();
    const context = view.mode === "context";
    const region = view.mode === "worlds" && ["modern", "rcw"].includes(view.world);
    svg.setAttribute("aria-hidden", String(region || (view.mode === "history" && story.dataset.projection === "globe")));
    borderLayers.forEach((layer, index) => fadeLayer(layer, weights[index] * (context ? 0.45 : 1)));
    labelLayers.forEach((layer, index) => {
      const weight = view.mode === "history" ? clamp01(1 - Math.abs(view.position - index) * 2.4) : weights[index];
      fadeLayer(layer, context ? 0 : weight);
    });
    const atlantropaShown = view.mode === "history" ? smooth(clamp01(view.position - 1)) : (view.mode === "worlds") && view.world === "1962" ? 1 : 0;
    fadeLayer(atlantropa, atlantropaShown);
    fadeLayer(oldCoast, 1 - atlantropaShown);
    if (view.mode === "worlds" && view.world === "blank") fadeLayer(borderLayers[0], .52);
    railGroup.toggleAttribute("hidden", !context);
    cityGroup.toggleAttribute("hidden", !context);
  }

  // Rail and cities reveal once when the context chapter opens. Scroll-scrubbing them
  // re-rasterized thousands of rail segments on every scroll frame.
  let reveal = null;
  function renderReveal(t) {
    railPaths.forEach((path, index) => {
      const rank = index / railPaths.length;
      path.setAttribute("stroke-dashoffset", (1 - clamp01(t * 1.7 - rank * 0.7)).toFixed(3));
    });
    cities.forEach((city, index) => {
      city.setAttribute("opacity", clamp01((t * 2 - 0.45 - (index / cities.length) * 0.6) * 4).toFixed(3));
    });
  }
  function startReveal() {
    if (reducedMotion) {
      renderReveal(1);
      return;
    }
    const start = performance.now();
    const token = (reveal = {});
    const step = (now) => {
      if (reveal !== token) return;
      const t = clamp01((now - start) / TIMING.reveal);
      renderReveal(smooth(t));
      if (t < 1 && view.mode === "context") requestAnimationFrame(step);
    };
    requestAnimationFrame(step);
  }

  function renderHud() {
    const strings = copy();
    const stateId = view.mode === "history" ? data.states[Math.round(view.position)].id
      : view.mode === "worlds" ? view.world : "1936";
    setText(family, strings.stateNames[stateId]);
    setText(date, strings.stateDates[stateId]);
  }

  function render() {
    if (view.mode === "history") renderHistory();
    renderOverlays();
    renderHud();
  }

  /* Labels: largest first; hide any that collide with a shown label or the page's own text. */
  let declutterTimer = 0;
  const scheduleDeclutter = (delay) => {
    clearTimeout(declutterTimer);
    declutterTimer = setTimeout(declutter, delay);
  };

  // Writes first, then every measurement in one pass, then the hide decisions:
  // interleaving them would force one layout per label.
  function declutter() {
    const blockers = [".stage-mark", ".nav"];
    if (view.mode === "history") blockers.push(".scrubber", ".caption--hero");
    else blockers.push(`[data-chapter="${view.mode}"] .caption`);
    const groups = [...labelLayers, cityGroup].map((group) => [...group.querySelectorAll("text")]);
    for (const texts of groups) {
      for (const text of texts) {
        text.removeAttribute("display");
        if (text.textContent !== text.dataset[language]) text.textContent = text.dataset[language];
      }
    }
    const blocked = blockers
      .map((selector) => document.querySelector(selector))
      .filter((node) => node && node.offsetParent !== null)
      .map((node) => toBox(node.getBoundingClientRect(), 8, 8));
    const boxes = groups.map((texts) => texts.map((text) => toBox(text.getBoundingClientRect(), 5, 3)));
    groups.forEach((texts, groupIndex) => {
      const kept = [...blocked];
      texts.forEach((text, index) => {
        const box = boxes[groupIndex][index];
        if (box.r - box.x < 12 || kept.some((other) => boxesOverlap(box, other))) text.setAttribute("display", "none");
        else kept.push(box);
      });
    });
  }

  // The SVG is slice-fitted: one viewBox unit is fit.k screen pixels.
  function setCamera() {
    const pan = stacked.matches ? { x: 0, y: 0 } : CAMERAS[view.mode];
    lens.style.transform = `translate(${(pan.x * fit.k).toFixed(1)}px, ${(pan.y * fit.k).toFixed(1)}px)`;
  }
  lens.addEventListener("transitionend", (event) => {
    // transitionend bubbles from every label and border inside the lens; only the camera move counts.
    if (event.target === lens && event.propertyName === "transform") scheduleDeclutter(0);
  });

  /* Public controls for the chapters. */
  const stageApi = {
    view,
    setMode(mode) {
      if (mode === view.mode) return;
      const fromHistory = view.mode === "history";
      view.mode = mode;
      story.dataset.mode = mode;
      tip.hidden = true;
      story.dataset.style = mode === "edit" ? view.style : "game";
      setCamera();
      // History draws its own colours from the scrubber; drop any recolour still in flight.
      if (mode === "history") sweep = null;
      else retarget(fromHistory ? TIMING.recolourFromHistory : TIMING.recolour);
      if (mode === "context") startReveal();
      render();
      // Labels are measured after the camera settles.
      scheduleDeclutter(reducedMotion ? 0 : TIMING.settle);
      document.dispatchEvent(new CustomEvent("landing:mode", { detail: mode }));
    },
    setStyle(style) {
      if (style === view.style) return;
      view.style = style;
      if (view.mode !== "edit") return;
      story.dataset.style = style;
      retarget(TIMING.style);
    },
    setWorld(world) {
      if (world === view.world) return;
      view.world = world;
      story.dataset.activeWorld = world;
      if (view.mode === "worlds") {
        retarget(TIMING.recolour);
        render();
      }
    },
    setPosition(position) {
      view.position = position;
      if (view.mode === "history") render();
    },
    paint(tag, colour) {
      const before = painted.get(tag) ?? null;
      if (before === colour) return false;
      paintHistory.push({ tag, before, colour });
      redoHistory.length = 0;
      painted.set(tag, colour);
      retarget(TIMING.paint);
      return true;
    },
    undo() {
      const last = paintHistory.pop();
      if (!last) return;
      redoHistory.push(last);
      if (last.before) painted.set(last.tag, last.before);
      else painted.delete(last.tag);
      retarget(TIMING.paint);
    },
    redo() {
      const next = redoHistory.pop();
      if (!next) return;
      painted.set(next.tag, next.colour);
      paintHistory.push(next);
      retarget(TIMING.paint);
    },
    reset() {
      redoHistory.length = 0;
      painted.clear();
      paintHistory.length = 0;
      retarget(TIMING.reset);
    },
    paintedCount: () => painted.size,
    canUndo: () => paintHistory.length > 0,
    canRedo: () => redoHistory.length > 0,
    colours: () => Object.fromEntries(painted),
    countries: [...new Set(atoms.map((atom) => atom.tag))].filter((tag) => data.names[0][tag]),
    nameOf: (tag) => data.names[0][tag]?.[language === "zh" ? 1 : 0] ?? tag,
    tip,
    tagAt: (clientX, clientY) => atomAt(clientX, clientY)?.tag ?? null,
    hitTarget: canvas,
    stageMarks: stage,
  };

  let resizeTimer = 0;
  new ResizeObserver(() => {
    sizeCanvas();
    setCamera();
    clearTimeout(resizeTimer);
    resizeTimer = setTimeout(() => scheduleDeclutter(0), 200);
  }).observe(lens);
  document.addEventListener("landing:language", () => { declutter(); render(); });

  document.addEventListener("landing:projection", () => {
    renderOverlays();
    if (story.dataset.projection === "map") queueDraw();
    scheduleDeclutter(0);
  });
  document.fonts.ready.then(() => scheduleDeclutter(0));
  sizeCanvas();
  setCamera();
  render();
  declutter();
  return stageApi;
}


/* The same timeline drives the globe, flat map and direct editor link. */
function initScrubber(onPosition) {
  const root = document.querySelector("[data-scrubber]");
  const track = root.querySelector("[data-track]");
  const thumb = root.querySelector("[data-thumb]");
  const fill = root.querySelector("[data-fill]");
  const ticks = [...root.querySelectorAll("[data-tick]")];
  const playButton = root.querySelector("[data-play]");
  const currentName = root.querySelector("[data-current-name]");
  const project = root.querySelector("[data-current-project]");
  const projects = ticks.map((tick) => {
    const year = tick.querySelector("b").textContent;
    return document.querySelector(`[data-world="${year}"] [data-sample-project-open-link]`);
  });
  const last = ticks.length - 1;
  let position = 0;
  let destination = 0;
  let direction = 1;
  let timer, frame;
  let playing = !reducedMotion;
  let loaded = false;
  let visible = true;
  let selected = -1;

  function sync() {
    const percent = `${position / last * 100}%`;
    thumb.style.left = percent;
    fill.style.width = percent;
    onPosition(position);
    const nearest = Math.round(position);
    if (nearest === selected) return;
    selected = nearest;
    for (const [i, tick] of ticks.entries()) {
      tick.classList.toggle("is-current", i === nearest);
      tick.setAttribute("aria-pressed", String(i === nearest));
    }
    track.setAttribute("aria-valuenow", ticks[nearest].querySelector("b").textContent);
    track.setAttribute("aria-valuetext", ticks[nearest].textContent.trim());
    setText(currentName, copy().scenarioTitles[nearest]);
    project.href = projects[nearest].href;
  }

  function schedule() {
    clearTimeout(timer);
    if (!loaded || !playing || !visible || document.hidden || frame) return;
    timer = setTimeout(() => {
      const stop = Math.round(position);
      if (stop + direction > last || stop + direction < 0) direction *= -1;
      move(stop + direction, 1850);
    }, 5800);
  }

  function move(target, duration = 700) {
    cancelAnimationFrame(frame);
    const from = position;
    destination = target;
    const start = performance.now();
    const step = (now) => {
      const t = reducedMotion || from === target || !duration ? 1 : clamp01((now - start) / duration);
      position = t === 1 ? target : from + (target - from) * easeInOut(t);
      sync();
      frame = t < 1 ? requestAnimationFrame(step) : 0;
      if (!frame) schedule();
    };
    step(start);
  }
  function setPlaying(next) {
    playing = next;
    playButton.dataset.state = playing ? "playing" : "paused";
    playButton.title = copy()[playing ? "pauseLabel" : "playLabel"];
    playButton.setAttribute("aria-label", playButton.title);
    if (!playing) move(position, 0);
    schedule();
  }
  function drag(event) {
    const rect = track.getBoundingClientRect();
    move(clamp01((event.clientX - rect.left) / rect.width) * last, 0);
  }
  track.addEventListener("pointerdown", (event) => {
    if (event.button !== 0 || !event.isPrimary) return;
    setPlaying(false);
    track.setPointerCapture(event.pointerId);
    drag(event);
  });
  track.addEventListener("pointermove", (event) => {
    if (track.hasPointerCapture(event.pointerId)) drag(event);
  });
  track.addEventListener("keydown", (event) => {
    const up = Math.floor(destination) + 1;
    const down = Math.ceil(destination) - 1;
    const targets = { ArrowRight: up, ArrowUp: up, ArrowLeft: down, ArrowDown: down, Home: 0, End: last };
    if (!Object.hasOwn(targets, event.key)) return;
    event.preventDefault();
    setPlaying(false);
    move(Math.max(0, Math.min(last, targets[event.key])));
  });
  ticks.forEach((tick, index) => tick.addEventListener("click", () => {
    setPlaying(false);
    move(index);
  }));
  playButton.addEventListener("click", () => {
    setPlaying(!playing);
    if (playing) {
      const stop = Math.round(position);
      direction = stop === last ? -1 : stop === 0 ? 1 : direction;
      move(stop + direction, 1500);
    }
  });
  document.addEventListener("landing:language", () => {
    selected = -1;
    setPlaying(playing);
    sync();
  });
  document.addEventListener("landing:mode", (event) => {
    visible = event.detail === "history";
    if (!visible && frame) move(destination, 0);
    schedule();
  });
  document.addEventListener("visibilitychange", schedule);
  // Keep the selection still while the visitor follows a scenario link.
  project.addEventListener("pointerenter", () => clearTimeout(timer));
  project.addEventListener("pointerleave", schedule);
  project.addEventListener("focus", () => clearTimeout(timer));
  project.addEventListener("blur", schedule);
  setPlaying(playing);
  sync();
  return {
    start() {
      loaded = true;
      schedule();
    },
    selectYear(index = Math.round(position)) {
      setPlaying(false);
      move(index, 0);
      return index;
    },
  };
}

/* A small 1936 workbench. The sample supplies the current schema and baseline.
   Only country colours are saved. Paper and night are preview treatments. */
async function saveProject(colours) {
  const link = document.querySelector('[data-world="1936"] [data-sample-project-list-link]');
  const response = await fetch(link.href);
  if (!response.ok) throw new Error(`Project fetch failed (${response.status})`);
  const sample = await response.json();
  const payload = {
    ...sample, timestamp: Date.now(), projectName: "Scenario Forge · 1936",
    sovereignBaseColors: { ...sample.sovereignBaseColors, ...colours },
    viewState: { center: [16, 50], k: 6 },
    // Sample legend labels describe the original inks.
    legendLabels: {},
    legendControl: { ...sample.legendControl, visible: false },
  };
  const file = new Blob([JSON.stringify(payload, null, 2)], { type: "application/json" });
  const download = document.createElement("a");
  download.href = URL.createObjectURL(file);
  download.download = "scenario-forge-1936.project.json";
  download.click();
  setTimeout(() => URL.revokeObjectURL(download.href), 30000);
}

function bindChoices(buttons, select, attribute = "aria-checked") {
  function choose(index) {
    buttons.forEach((button, i) => {
      button.setAttribute(attribute, String(i === index));
      button.tabIndex = i === index ? 0 : -1;
    });
    select(index);
  }
  buttons.forEach((button, index) => {
    button.addEventListener("click", () => choose(index));
    button.addEventListener("keydown", (event) => {
      const previous = (index - 1 + buttons.length) % buttons.length;
      const following = (index + 1) % buttons.length;
      const next = {
        ArrowRight: following, ArrowDown: following, ArrowLeft: previous, ArrowUp: previous,
        Home: 0, End: buttons.length - 1,
      }[event.key];
      if (!Number.isInteger(next)) return;
      event.preventDefault();
      buttons[next].focus();
      choose(next);
    });
  });
  choose(0);
}

function initPaint(stage) {
  const chapter = document.querySelector("#edit");
  const counter = chapter.querySelector("[data-paint-count]");
  const country = chapter.querySelector("[data-country]");
  const undo = chapter.querySelector("[data-paint-undo]");
  const redo = chapter.querySelector("[data-paint-redo]");
  const reset = chapter.querySelector("[data-paint-reset]");
  const save = chapter.querySelector("[data-save-paint]");
  const status = chapter.querySelector("[data-save-status]");
  const message = status.querySelector("span");
  let colour;
  const swatches = PAINT_COLOURS.map((value) => {
    const button = Object.assign(document.createElement("button"), { type: "button", className: "swatch" });
    button.style.setProperty("--c", value);
    button.setAttribute("role", "radio");
    return chapter.querySelector("[data-swatches]").appendChild(button);
  });
  bindChoices(swatches, (index) => { colour = PAINT_COLOURS[index]; });
  const styles = [...chapter.querySelectorAll("[data-style-option]")];
  bindChoices(styles, (index) => stage.setStyle(styles[index].dataset.styleOption));

  const sync = () => {
    status.hidden = true;
    counter.textContent = copy().paintCount(stage.paintedCount());
    undo.disabled = !stage.canUndo();
    redo.disabled = !stage.canRedo();
    reset.disabled = stage.paintedCount() === 0;
  };
  function translate() {
    swatches.forEach((button, index) => button.setAttribute("aria-label", copy().paintNames[index]));
    const options = stage.countries.map((tag) => new Option(stage.nameOf(tag), tag));
    options.sort((a, b) => a.text.localeCompare(b.text, language));
    country.replaceChildren(new Option(copy().selectCountry, ""), ...options);
    sync();
  }
  function paint(tag) {
    if (tag && stage.paint(tag, colour)) sync();
  }
  country.addEventListener("change", () => {
    paint(country.value);
    country.value = "";
  });
  stage.hitTarget.addEventListener("click", (event) => {
    if (stage.view.mode === "edit") paint(stage.tagAt(event.clientX, event.clientY));
  });
  stage.hitTarget.addEventListener("pointermove", (event) => {
    if (stage.view.mode !== "edit" || event.pointerType !== "mouse") return;
    const tag = stage.tagAt(event.clientX, event.clientY);
    stage.tip.hidden = !tag;
    if (!tag) return;
    const box = stage.stageMarks.getBoundingClientRect();
    setText(stage.tip, stage.nameOf(tag));
    stage.tip.style.left = `${Math.min(box.width - 90, Math.max(90, event.clientX - box.left))}px`;
    stage.tip.style.top = `${Math.max(130, event.clientY - box.top)}px`;
    stage.tip.style.setProperty("--c", colour);
  });
  stage.hitTarget.addEventListener("pointerleave", () => { stage.tip.hidden = true; });
  undo.addEventListener("click", () => { stage.undo(); sync(); });
  redo.addEventListener("click", () => { stage.redo(); sync(); });
  reset.addEventListener("click", () => { stage.reset(); sync(); });
  save.addEventListener("click", async () => {
    save.disabled = true;
    try {
      await saveProject(stage.colours());
      message.textContent = copy().saveSuccess;
      status.querySelector("a").hidden = false;
    } catch {
      message.textContent = copy().saveError;
      status.querySelector("a").hidden = true;
    } finally {
      status.hidden = false;
      save.disabled = false;
    }
  });
  document.addEventListener("landing:language", translate);
  translate();
}

function initWorlds(stage) {
  const worlds = [...document.querySelectorAll("[data-world]")];
  function select(world) {
    // Near the end of the library the next chapter pushes the sticky preview
    // off screen. Bring it back when a visitor chooses another map.
    const { top } = stage.stageMarks.getBoundingClientRect();
    if (top < -1) window.scrollBy({ top, behavior: reducedMotion ? "instant" : "smooth" });
    if (stage.view.mode !== "worlds") stage.setMode("worlds");
    stage.setWorld(world.dataset.world);
    for (const item of worlds) {
      item.querySelector(".world__pick").setAttribute("aria-pressed", String(item === world));
    }
  }
  worlds.forEach((world) => {
    const button = world.querySelector(".world__pick");
    button.setAttribute("aria-pressed", String(world.dataset.world === stage.view.world));
    button.addEventListener("click", () => select(world));
    const name = world.querySelector("b");
    name.id = `world-${world.dataset.world}`;
    world.querySelectorAll("a").forEach((link) => link.setAttribute("aria-describedby", name.id));
  });
  document.querySelectorAll("[data-layer]").forEach((button) => {
    button.addEventListener("click", () => {
      const hidden = button.getAttribute("aria-pressed") === "true";
      button.setAttribute("aria-pressed", String(!hidden));
      stage.stageMarks.classList.toggle(`hide-${button.dataset.layer}`, hidden);
    });
  });
}

/* Native-pixel HGO view. Keep the focal point fixed while zooming through
   the world and Europe crops, without tying zoom to the page's scroll. */
async function initHgo() {
  const response = await fetch("./assets/hgo-zoom.json");
  if (!response.ok) return;
  const { native, detail, focus, counts } = await response.json();
  const section = document.querySelector("[data-hgo]");
  const frame = section.querySelector(".hgo__stage");
  const camera = section.querySelector("[data-camera]");
  const slider = section.querySelector("input");
  const zoom = section.querySelector("[data-zoom]");
  const place = (selector, { x = 0, y = 0, width, height }) => {
    Object.assign(section.querySelector(selector).style, {
      left: `${x}px`, top: `${y}px`, width: `${width}px`, height: `${height}px`,
    });
  };
  place("[data-hgo-world]", native);
  place("[data-hgo-detail]", detail);
  section.querySelectorAll("[data-count]").forEach((node) => {
    setText(node, counts[node.dataset.count].toLocaleString("en-US"));
  });
  const render = () => {
    const width = frame.clientWidth, height = frame.clientHeight;
    const fit = Math.min(width / native.width, height / native.height);
    const scale = fit * (8 / fit) ** (slider.valueAsNumber / 100);
    const axis = (size, length, point) => {
      const offset = size / 2 - point * scale;
      return length * scale <= size ? (size - length * scale) / 2 : Math.min(0, Math.max(size - length * scale, offset));
    };
    const x = axis(width, native.width, focus.x);
    const y = axis(height, native.height, focus.y);
    camera.style.transform = `translate(${x}px, ${y}px) scale(${scale})`;
    section.classList.toggle("is-detail", scale > .5);
    const value = `×${scale.toFixed(2)}`;
    setText(zoom, value);
    slider.setAttribute("aria-valuetext", value);
  };
  section.querySelector(".hgo__controls").hidden = false;
  section.classList.add("is-ready");
  section.querySelectorAll("[data-zoom-stop]").forEach((button) => button.addEventListener("click", () => {
    slider.value = button.dataset.zoomStop;
    render();
  }));
  slider.addEventListener("input", render);
  new ResizeObserver(render).observe(frame);
  render();
}

// The two halves of the 1939 capture have the same camera. Keep one
// accessible image and use a clipped second view of it as the overlay.
function initComparison() {
  const root = document.querySelector("[data-compare]");
  const slider = root.querySelector("input");
  const image = root.querySelector("img");
  function render() {
    const value = slider.valueAsNumber;
    root.style.setProperty("--split", value + "%");
    slider.setAttribute("aria-valuetext", `${copy().countries} ${value}%, ${copy().factions} ${100 - value}%`);
  }
  root.querySelectorAll("[data-split]").forEach((button) => {
    button.addEventListener("click", () => {
      slider.value = button.dataset.split;
      render();
    });
  });
  slider.addEventListener("input", render);
  document.addEventListener("landing:language", render);
  const show = () => root.style.setProperty("--modes", `url("${image.src}")`);
  if (image.complete) show();
  else image.addEventListener("load", show, { once: true });
  root.classList.add("is-ready");
  render();
}

function initTour() {
  const list = document.querySelector(".guide-list");
  const tabs = [...list.querySelectorAll('[role="tab"]')];
  const panels = tabs.map((tab) => document.getElementById(tab.getAttribute("aria-controls")));
  // Let the first image's native lazy load bring in the rest of this gallery
  // nearby. A hidden panel alone would remain unloaded until its first click.
  const images = panels.map((panel) => panel.querySelector("img"));
  const preload = () => images.forEach((image) => { image.loading = "eager"; });
  if (images[0].complete) preload();
  else images[0].addEventListener("load", preload, { once: true });
  bindChoices(tabs, (index) => {
    panels.forEach((panel, i) => { panel.hidden = index !== i; });
  }, "aria-selected");
  const orient = () => list.setAttribute("aria-orientation", stacked.matches ? "horizontal" : "vertical");
  stacked.addEventListener("change", orient);
  orient();
}

function initViewer() {
  const viewer = document.querySelector("[data-viewer]");
  if (!viewer.showModal) return;
  document.querySelectorAll("[data-expand]").forEach((button) => {
    button.setAttribute("aria-haspopup", "dialog");
    button.addEventListener("click", () => {
      const image = button.closest(".shot, .compare").querySelector("img").cloneNode();
      image.loading = "eager";
      viewer.querySelector("[data-picture]").replaceChildren(image);
      setText(viewer.querySelector("figcaption"), image.alt);
      viewer.showModal();
    });
  });
  viewer.addEventListener("click", (event) => {
    if (event.target === viewer) viewer.close();
  });
}

function initNavigation() {
  const nav = document.querySelector(".nav");
  const button = nav.querySelector("[data-menu]");
  const menu = (open) => {
    button.setAttribute("aria-expanded", String(open));
    nav.classList.toggle("is-open", open);
  };
  button.addEventListener("click", () => {
    const open = !nav.classList.contains("is-open");
    menu(open);
    if (open) nav.querySelector("nav a").focus({ preventScroll: true });
  });
  document.addEventListener("keydown", (event) => {
    if (event.key === "Escape" && nav.classList.contains("is-open")) {
      menu(false);
      button.focus();
    }
  });
  document.addEventListener("click", (event) => {
    if (!nav.contains(event.target) || event.target.closest("a")) menu(false);
  });
  nav.addEventListener("focusout", (event) => {
    if (event.relatedTarget && !nav.contains(event.relatedTarget)) menu(false);
  });
  const update = () => nav.classList.toggle("is-scrolled", scrollY > 16);
  addEventListener("scroll", update, { passive: true });
  update();
}

function initChapters(stage) {
  const chapters = [...document.querySelectorAll("[data-chapter]")];
  let scheduled = false;
  const update = () => {
    scheduled = false;
    const middle = innerHeight * (stacked.matches ? .69 : .5);
    const active = chapters.find((item) => {
      const rect = item.getBoundingClientRect();
      return rect.top <= middle && rect.bottom > middle;
    });
    if (active) stage.setMode(active.dataset.chapter);
  };
  const schedule = () => {
    if (scheduled) return;
    scheduled = true;
    requestAnimationFrame(update);
  };
  addEventListener("scroll", schedule, { passive: true });
  addEventListener("resize", schedule);
  document.addEventListener("landing:language", schedule);
  update();
}

function drawStars() {
  const canvas = document.querySelector("[data-sky]");
  const context = canvas.getContext("2d");
  const paint = () => {
    const width = canvas.clientWidth, height = canvas.clientHeight;
    const scale = Math.min(devicePixelRatio, 2);
    canvas.width = width * scale;
    canvas.height = height * scale;
    context.scale(scale, scale);
    let seed = 1936;
    const random = () => (seed = seed * 16807 % 2147483647) / 2147483647;
    for (let i = 0; i < width * height / 780; i++) {
      const x = width * random(), y = height * random();
      const r = .3 + random() ** 5 * .95;
      context.fillStyle = i % 4 ? "#a5c5ec" : "#ffe3b7";
      context.globalAlpha = (.18 + random() * .78) * Math.min(1, x / width + .2);
      context.beginPath();
      context.arc(x, y, r, 0, Math.PI * 2);
      context.fill();
      if (i % 78 === 0) {
        context.globalAlpha *= .6;
        context.fillRect(x - 3, y, 6, .7);
        context.fillRect(x, y - 4, .7, 8);
      }
    }
  };
  new ResizeObserver(paint).observe(canvas);
}

function boot() {
  document.documentElement.classList.add("js");
  const story = document.querySelector("[data-story]");
  if (language !== "en") applyLanguage(language);
  document.querySelector("[data-lang-toggle]").addEventListener("click", () => {
    applyLanguage(language === "en" ? "zh" : "en");
    const url = new URL(location.href);
    if (url.searchParams.has("lang")) {
      url.searchParams.set("lang", language);
      history.replaceState(null, "", url);
    }
  });
  const describeIcons = () => {
    for (const control of document.querySelectorAll(".round[aria-label], [download][aria-label]")) {
      control.title = control.getAttribute("aria-label");
    }
  };
  describeIcons();
  document.addEventListener("landing:language", describeIcons);
  initNavigation();
  initComparison();
  initTour();
  initViewer();
  drawStars();
  initHgo().catch((error) => console.warn("HGO preview unavailable", error));

  const globe = initGlobe(story, reducedMotion);
  let stage, current = 0;
  const timeline = initScrubber((position) => {
    current = position;
    globe?.setPosition(position);
    stage?.setPosition(position);
  });
  bindGlobeLinks(story, globe, timeline.selectYear);
  const mapReady = fetch("./assets/history-scrubber.json")
    .then((response) => {
      if (!response.ok) throw new Error(`Map fetch failed (${response.status})`);
      return response.json();
    })
    .then((data) => {
      stage = initStage(data);
      stage.setPosition(current);
      initPaint(stage);
      initWorlds(stage);
      story.classList.add("map-ready");
      initChapters(stage);
    })
    .catch((error) => {
      console.warn("Map data unavailable", error);
      story.classList.add("map-unavailable");
      if (story.classList.contains("globe-unavailable")) story.dataset.projection = "poster";
      else if (story.dataset.projection === "map") story.querySelector('[data-projection-option="globe"]').click();
      story.querySelector("[data-map-status]").hidden = false;
      for (const pick of story.querySelectorAll(".world__pick")) pick.disabled = true;
      story.querySelector("[data-projections]").hidden = true;
    });
  // On a slow connection, keep the date and editor link in sync with the
  // first visible frame. Manual year selection still works while loading.
  (globe?.ready ?? mapReady).then(timeline.start);
}

boot();
