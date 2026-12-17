// A perspective globe for the cover. The three plates are baked from scenario
// ownership, hillshade and city positions by tools/build_landing_globe.py.
// The flat atlas and its controls also work without WebGL.
const YEARS = [1936, 1939, 1962];
const HOME = { longitude: 23, latitude: 36 };
const radians = Math.PI / 180;
const clamp = (value, low, high) => Math.max(low, Math.min(high, value));
const wrap = (angle) => ((angle + 180) % 360 + 360) % 360 - 180;

const VERTEX = `#version 300 es
out vec2 plane;
void main() {
  plane = vec2(gl_VertexID == 1 ? 3. : -1., gl_VertexID == 2 ? 3. : -1.);
  gl_Position = vec4(plane, 0., 1.);
}`;

const FRAGMENT = `#version 300 es
precision highp float;
in vec2 plane;
out vec4 colour;
uniform vec2 centre;
uniform float phase;
uniform float night;
uniform sampler2D first, second;
const float PI = 3.14159265359;
void main() {
  // Intersect an eye ray with a unit sphere. The outer 8% is reserved for air.
  vec2 p = plane * 1.08;
  float radius = length(p);
  float edge = fwidth(radius);
  vec3 sun = normalize(vec3(-.78, .56, .48 - night * 1.15));
  float bearing = max(0., dot(p, normalize(sun.xy)));
  vec3 sky = mix(vec3(.22, .58, .92), vec3(1., .74, .41), pow(bearing, 7.));
  float air = max(0., radius - 1.);
  float scatter = (.49 * exp(-air * 150.) + .23 * exp(-air * 44.)) * (.26 + bearing);
  vec4 halo = vec4(sky, scatter);

  const float eye = 3.45;
  float s = (eye - sqrt(max(0., 1. - dot(p,p)))) / (eye * eye - 1. + dot(p,p));
  vec3 n = normalize(vec3(p * s * sqrt(eye * eye - 1.), eye - s * (eye * eye - 1.)));
  vec3 v = n;
  v.xy = mat2(.965926, -.258819, .258819, .965926) * n.xy;
  float c = cos(centre.y), t = sin(centre.y);
  v.yz = mat2(c, -t, t, c) * v.yz;
  vec2 uv = vec2(.5 + (atan(v.x, v.z) + centre.x) / (2. * PI), .5 - asin(clamp(v.y,-1.,1.)) / PI);
  vec2 dx = dFdx(uv), dy = dFdy(uv);
  dx.x -= round(dx.x);
  dy.x -= round(dy.x);
  vec3 a = textureGrad(first, uv, dx * .63, dy * .63).rgb;
  vec3 b = textureGrad(second, uv, dx * .63, dy * .63).rgb;
  float sweep = smoothstep(.0, .55, phase * 1.55 - (p.x + 1.) * .5);
  vec3 atlas = mix(a, b, sweep);
  // Indigo shadows, warm paper highlights and a fine engraved graticule.
  float cosine = dot(n, sun);
  float daylight = smoothstep(-.18, .64, cosine);
  float luma = dot(atlas, vec3(.25, .6, .15));
  vec3 paper = mix(vec3(luma), atlas, .82);
  vec3 dark = vec3(.014, .042, .082) + paper * vec3(.17, .25, .35);
  vec3 surface = mix(dark, paper * vec3(.99, .91, .78), daylight);
  surface += vec3(.84, .52, .15) * smoothstep(.81, .995, atlas.r) * (1. - .6 * daylight);
  float water = 1. - smoothstep(.08, .22, atlas.r);
  surface += water * vec3(.02,.12,.18) * pow(max(cosine,0.),3.);
  vec2 cells = vec2(24., 12.);
  vec2 grid = abs(fract(uv * cells + .5) - .5) / max((abs(dx) + abs(dy)) * cells, vec2(.0001));
  float line = 1. - smoothstep(.0, .8, min(grid.x,grid.y));
  surface += vec3(.14,.17,.18) * line * (.25 + .65 * water) * (1. - smoothstep(.95,1.,radius));
  surface += vec3(.03,.085,.12) * smoothstep(.85, 1., radius);
  surface += sky * (.98 * pow(min(radius,1.), 90.) + .26 * pow(min(radius,1.),12.)) * (.22 + bearing);
  surface += vec3(1.,.86,.62) * pow(min(radius,1.), 300.) * pow(bearing, 5.);
  colour = mix(vec4(surface, 1.), halo, smoothstep(1. - edge, 1. + edge, radius));
}`;

function renderer(canvas, gl) {
  const program = gl.createProgram();
  for (const [type, source] of [[gl.VERTEX_SHADER, VERTEX], [gl.FRAGMENT_SHADER, FRAGMENT]]) {
    const shader = gl.createShader(type);
    gl.shaderSource(shader, source);
    gl.compileShader(shader);
    gl.attachShader(program, shader);
    gl.deleteShader(shader);
  }
  gl.linkProgram(program);
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(program));
  gl.useProgram(program);
  const uniform = (name) => gl.getUniformLocation(program, name);
  const centre = uniform("centre"), phase = uniform("phase"), night = uniform("night");
  gl.uniform1i(uniform("first"), 0);
  gl.uniform1i(uniform("second"), 1);
  const compact = innerWidth <= 1100 || navigator.deviceMemory <= 4 || gl.getParameter(gl.MAX_TEXTURE_SIZE) < 4096;
  const textures = [];
  async function load(index, priority = "low") {
    const image = new Image();
    image.fetchPriority = priority;
    image.src = `./assets/hero-atlas-${YEARS[index]}${compact ? "-small" : ""}.webp`;
    await image.decode();
    const texture = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, texture);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, image);
    gl.generateMipmap(gl.TEXTURE_2D);
    textures[index] = texture;
  }
  function draw({ longitude, latitude }, position, darkness) {
    const segment = Math.min(Math.floor(position), YEARS.length - 2);
    const from = textures[segment] || textures[segment + 1] || textures.find(Boolean);
    if (!from) return;
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, from);
    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, textures[segment + 1] || from);
    gl.uniform2f(centre, longitude * radians, latitude * radians);
    gl.uniform1f(phase, position - segment);
    gl.uniform1f(night, darkness);
    gl.viewport(0, 0, canvas.width, canvas.height);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
  }
  return { load, draw };
}

function degrees(value, positive, negative) {
  return `${Math.abs(value).toFixed(1)}° ${value < 0 ? negative : positive}`;
}

export function initGlobe(story, reducedMotion) {
  const canvas = story.querySelector("[data-globe]");
  const reset = story.querySelector("[data-recentre]");
  const light = story.querySelector("[data-night]");
  const coords = story.querySelector("[data-coordinates]");
  const viewer = story.querySelector("[data-globe-viewer]");
  const explore = story.querySelector("[data-explore]");
  const regions = [...viewer.querySelectorAll("[data-lon]")];
  const projectionButtons = [...story.querySelectorAll("[data-projection-option]")];
  const view = { ...HOME };
  let engine, frame, dragging;
  let position = 0;
  let darkness = 0;
  let lighting, rotation;
  let manualView = false;
  let available = true;

  function tween(duration, step) {
    const start = performance.now();
    return (now) => {
      const t = reducedMotion ? 1 : clamp((now - start) / duration, 0, 1);
      step(t * t * (3 - 2 * t));
      return t < 1;
    };
  }
  const draw = (now) => {
    frame = 0;
    if (document.hidden || story.dataset.projection !== "globe") return;
    if (story.dataset.mode !== "history" && !viewer.open) return;
    if (rotation && !rotation(now)) rotation = null;
    if (lighting && !lighting(now)) lighting = null;
    engine?.draw(view, position, darkness);
    if (rotation || lighting) requestDraw();
    const readout = `${degrees(view.latitude,"N","S")}  /  ${degrees(view.longitude,"E","W")}`;
    if (coords.textContent !== readout) coords.textContent = readout;
  };
  const requestDraw = () => {
    if (!frame) frame = requestAnimationFrame(draw);
  };
  const project = (projection) => {
    story.dataset.projection = projection;
    projectionButtons.forEach((button) => button.setAttribute("aria-pressed", String(button.dataset.projectionOption === projection)));
    requestDraw();
    document.dispatchEvent(new Event("landing:projection"));
  };
  const fallback = () => {
    available = false;
    if (viewer.open) viewer.close();
    story.classList.remove("globe-ready");
    story.classList.add("globe-unavailable");
    project(story.classList.contains("map-unavailable") ? "poster" : "map");
    story.querySelector("[data-projections]").hidden = true;
  };
  const gl = canvas.getContext("webgl2", { alpha: true, premultipliedAlpha: false, antialias: false, powerPreference: "low-power" });
  if (!gl) {
    fallback();
    return;
  }
  canvas.addEventListener("webglcontextlost", fallback);
  const resize = () => {
    const size = Math.min(1500, Math.round(canvas.clientWidth * clamp(devicePixelRatio || 1, 1.5, 2)));
    if (size && size !== canvas.width) canvas.width = canvas.height = size;
    requestDraw();
  };
  new ResizeObserver(resize).observe(canvas);
  resize();
  projectionButtons.forEach((button) => button.addEventListener("click", () => project(button.dataset.projectionOption)));
  light.addEventListener("click", () => {
    const from = darkness;
    const to = Number(light.getAttribute("aria-pressed") !== "true");
    light.setAttribute("aria-pressed", String(!!to));
    lighting = tween(850, (t) => { darkness = from + (to - from) * t; });
    requestDraw();
  });
  function indicate(active) {
    for (const region of regions) region.setAttribute("aria-pressed", String(region === active));
  }
  const rotate = (longitude, latitude) => {
    if (viewer.querySelector('[aria-pressed="true"][data-lon]')) indicate(null);
    manualView = true;
    rotation = null;
    view.longitude = wrap(longitude);
    view.latitude = clamp(latitude, -88, 88);
    requestDraw();
  };
  function flyTo(target, region) {
    manualView = true;
    indicate(region);
    const { latitude, longitude } = view;
    const delta = wrap(target.longitude - longitude);
    rotation = tween(820 + Math.abs(delta) * 4, (t) => {
      view.longitude = wrap(longitude + delta * t);
      view.latitude = latitude + (target.latitude - latitude) * t;
    });
    requestDraw();
  }
  const home = () => flyTo(HOME);
  reset.addEventListener("click", home);
  indicate(null);
  for (const region of regions) {
    region.addEventListener("click", () => flyTo({
      longitude: Number(region.dataset.lon),
      latitude: Number(region.dataset.lat),
    }, region));
  }

  // Move the existing controls and GL context into the native dialog. A
  // second canvas would double texture memory and lose the visitor's camera.
  const hero = story.querySelector(".hero");
  const sky = hero.querySelector(".hero__space");
  const planet = hero.querySelector(".planet");
  const scrubber = hero.querySelector("[data-scrubber]");
  explore.hidden = !viewer.showModal;
  function openViewer() {
    if (viewer.open || !available || !viewer.showModal) return;
    viewer.prepend(sky);
    viewer.querySelector(".globe-viewer__stage").append(planet);
    viewer.append(scrubber);
    viewer.showModal();
    canvas.focus({ preventScroll: true });
    resize();
  }
  explore.addEventListener("click", openViewer);
  viewer.addEventListener("close", () => {
    hero.prepend(sky);
    hero.querySelector(".hero__inner").append(planet);
    hero.append(scrubber);
    if (available) explore.focus({ preventScroll: true });
    resize();
  });
  canvas.addEventListener("keydown", (event) => {
    const step = event.shiftKey ? 30 : 8;
    const moves = { ArrowLeft: [-step, 0], ArrowRight: [step, 0], ArrowUp: [0, step], ArrowDown: [0, -step] };
    if (event.key === "Home") home();
    else if (Object.hasOwn(moves, event.key)) {
      const [dx, dy] = moves[event.key];
      rotate(view.longitude + dx, view.latitude + dy);
    } else return;
    event.preventDefault();
  });
  canvas.addEventListener("pointerdown", (event) => {
    if (!event.isPrimary || event.button !== 0) return;
    canvas.setPointerCapture(event.pointerId);
    dragging = { ...view, x: event.clientX, y: event.clientY };
  });
  canvas.addEventListener("pointermove", (event) => {
    if (!dragging || !canvas.hasPointerCapture(event.pointerId)) return;
    const k = 150 / canvas.clientWidth;
    rotate(dragging.longitude - (event.clientX - dragging.x) * k, dragging.latitude + (event.clientY - dragging.y) * k);
  });
  canvas.addEventListener("lostpointercapture", () => { dragging = null; });
  document.addEventListener("landing:mode", requestDraw);
  document.addEventListener("visibilitychange", requestDraw);
  const prepare = async () => {
    try {
      engine = renderer(canvas, gl);
      const first = parseView(location.hash)?.index ?? 0;
      await engine.load(first, "high");
      if (!available) return;
      if (!reducedMotion && !manualView && position === 0 && story.dataset.mode === "history") {
        rotation = tween(1650, (t) => {
          view.longitude = HOME.longitude - 9 * (1 - t);
          view.latitude = HOME.latitude - 3 * (1 - t);
        });
      }
      story.classList.add("globe-ready");
      requestDraw();
      // Decode the other dates one at a time to bound peak memory.
      for (const index of YEARS.keys()) {
        if (index === first || !available) continue;
        await engine.load(index);
        requestDraw();
      }
    } catch (error) {
      console.warn("Globe unavailable. Using the flat atlas.", error);
      fallback();
    }
  };
  const ready = prepare();
  function setPosition(value) {
    if (!available || position === value) return;
    position = value;
    if (!manualView && !reducedMotion) {
      rotation = null;
      view.longitude = HOME.longitude - position * 5;
      view.latitude = HOME.latitude + Math.sin(position * Math.PI / 2) * 9;
    }
    requestDraw();
  }
  function restore({ longitude, latitude, night }) {
    if (!available) return;
    if (story.dataset.projection !== "globe") project("globe");
    lighting = null;
    darkness = Number(night);
    light.setAttribute("aria-pressed", String(night));
    rotate(longitude, latitude);
    indicate(regions.find(item => Number(item.dataset.lon) === longitude && Number(item.dataset.lat) === latitude));
    openViewer();
  }
  function snapshot() {
    const region = regions.find(item => item.getAttribute("aria-pressed") === "true");
    return {
      latitude: region ? Number(region.dataset.lat) : Number(view.latitude.toFixed(1)),
      longitude: region ? Number(region.dataset.lon) : Number(view.longitude.toFixed(1)),
      night: light.getAttribute("aria-pressed") === "true",
    };
  }
  return { setPosition, restore, snapshot, ready };
}

function parseView(hash) {
  if (hash === "#globe") return { index: 0, ...HOME, night: false };
  const match = /^#globe\/(\d{4})\/(-?\d{1,2}(?:\.\d)?)\/(-?\d{1,3}(?:\.\d)?)(\/night)?$/.exec(hash);
  if (!match) return null;
  const index = YEARS.indexOf(Number(match[1]));
  const latitude = Number(match[2]), longitude = Number(match[3]);
  if (index < 0 || Math.abs(latitude) > 88 || Math.abs(longitude) > 180) return null;
  return { index, latitude, longitude, night: Boolean(match[4]) };
}

// A view lives entirely in the fragment. Leave language, tracking parameters
// and the visitor's work out of shared URLs. A flat atlas can still open the year.
export function bindGlobeLinks(story, globe, selectYear) {
  const viewer = story.querySelector("[data-globe-viewer]");
  const share = viewer.querySelector("[data-share-view]");
  const notice = viewer.querySelector('[role="status"] span');
  const link = viewer.querySelector("input");
  let timer;
  function clearNotice() {
    clearTimeout(timer);
    notice.hidden = link.hidden = true;
  }
  function visit() {
    const target = parseView(location.hash);
    clearNotice();
    if (!target) {
      if (viewer.open) viewer.close();
      return;
    }
    window.scrollTo({ top: 0, behavior: "instant" });
    selectYear(target.index);
    globe?.restore(target);
  }
  window.addEventListener("hashchange", visit);
  viewer.addEventListener("close", () => {
    clearNotice();
    if (parseView(location.hash)) history.replaceState(history.state, "", location.pathname + location.search);
  });
  share.addEventListener("click", async () => {
    clearNotice();
    const year = YEARS[selectYear()];
    const { latitude, longitude, night } = globe.snapshot();
    const url = new URL(location.href);
    url.search = "";
    url.hash = `globe/${year}/${latitude}/${longitude}${night ? "/night" : ""}`;
    try {
      await navigator.clipboard.writeText(url.href);
      notice.hidden = false;
      timer = setTimeout(clearNotice, 2200);
    } catch {
      // Clipboard permissions vary by browser. Keep the URL selectable.
      link.value = url.href;
      link.hidden = false;
      link.focus();
      link.select();
    }
  });
  link.addEventListener("blur", clearNotice);
  visit();
}
