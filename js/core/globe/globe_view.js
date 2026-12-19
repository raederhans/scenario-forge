import { pageResourceBudget } from "../runtime_resource_budget.js";
import { hexToRgb, normalizeHexColor } from "../color_hex_utils.js";
import { createGlobeCamera, GLOBE_DIAMETER_RATIO, GLOBE_MIN_ZOOM, GLOBE_MAX_ZOOM, GLOBE_TERRAIN_MAX_ZOOM } from "./globe_camera.js";
import { createGlobeTerrain, TERRAIN_SHADER, HIGHLANDS_SHADER } from "./globe_terrain.js";
import { createTerrainSites } from "./globe_terrain_sites.js";
import { createGlobeCinema } from "./globe_cinema.js";
import { WEATHER_SHADER } from "./globe_weather.js";
import { CIRCULATION_SHADER } from "./globe_circulation.js";
import { OCEAN_CURRENT_SHADER } from "./globe_ocean_currents.js";
import { SEDIMENT_SHADER, bindGlobeSediment } from "./globe_sediment.js";
import { FROST_SHADER } from "./globe_frost.js";
import { AURORA_SHADER } from "./globe_aurora.js";
import { LITTORAL_SHADER } from "./globe_littoral.js";
import { VALLEY_FOG_SHADER } from "./globe_valley_fog.js";
import { COASTAL_REFLECTION_SHADER } from "./globe_coastal_reflections.js";
import { RIVER_SURFACE_SHADER } from "./globe_river_surface.js";
import { SHORE_SHADER } from "./globe_shore.js";
import { createGlobeOcean, OCEAN_SHADER } from "./globe_ocean.js";
import { createGlobeDetail, DETAIL_SHADER } from "./globe_detail.js";
import { createGlobeAnnotations } from "./globe_annotations.js";
import { createGlobeHighlights, createGlobePicker } from "./globe_picking.js";
import { createGlobeBrushOverlay } from "./globe_brush_overlay.js";
import { createGlobeEnvironment } from "./globe_environment.js";
import { SKY_SHADER } from "./globe_sky.js";
import { RELIEF_SHADER } from "./globe_relief.js";
import { LAND_MATERIAL_SHADER } from "./globe_land_material.js";
import { SURFACE_SHADER } from "./globe_surface.js";
import { bakeGlobe } from "./globe_baker.js";

const MAX_DEVICE_PIXEL_RATIO = 2;
const MAX_VIEWPORT_PIXELS = 4 * 1024 * 1024;
const WHEEL_LINE_PIXELS = 16;
const ZOOM_DURATION_MS = 160;
const PROGRAM_WAIT_LIMIT_MS = 30_000;

const VERTEX_SHADER = `#version 300 es
out vec2 screen;
void main() {
  screen = gl_VertexID == 0 ? vec2(-1., -1.) :
           gl_VertexID == 1 ? vec2(3., -1.) : vec2(-1., 3.);
  gl_Position = vec4(screen, 0., 1.);
}`;

const FRAGMENT_SHADER = `#version 300 es
precision highp float;
precision highp sampler2D;
in vec2 screen;
uniform vec2 viewportScale;
uniform mat3 camera;
uniform sampler2D world;
uniform sampler2D selectedMap;
uniform bool selectedMapActive;
uniform vec4 previewColor;
uniform bool litGlobe, starsEnabled, oceanReflection, nightLights;
uniform vec3 sunDirection;
uniform bool storms, cinematic, cityBlocks;
uniform float lightBrightness, cloudDensity, cloudSeconds, exposure, flare;
uniform float terrainStrength, waveSeconds, globeZoom, landBlend;
uniform float cloudBounce, coastalReflection, valleyFog;
uniform vec2 seasonPhase, celestialRotation;
uniform float currentStrength, sedimentStrength;
uniform bool compactEffects;
out vec4 color;
const float PI = 3.141592653589793;
${OCEAN_SHADER}
${DETAIL_SHADER}
${TERRAIN_SHADER}
${SKY_SHADER}
${CIRCULATION_SHADER}
${OCEAN_CURRENT_SHADER}
${SEDIMENT_SHADER}
${AURORA_SHADER}
${RELIEF_SHADER}
${LAND_MATERIAL_SHADER}
${FROST_SHADER}
${HIGHLANDS_SHADER}
${SURFACE_SHADER}
${WEATHER_SHADER}
${COASTAL_REFLECTION_SHADER}
${SHORE_SHADER}
${LITTORAL_SHADER}
${RIVER_SURFACE_SHADER}
${VALLEY_FOG_SHADER}

vec3 lightSurface(vec3 base, vec3 point, vec3 eyeDir, vec2 uv, vec2 dx, vec2 dy,
                  float pixelRadius, float land, float lake, float shore, float ice, vec3 drift) {
  float cosine = dot(point, sunDirection);
  float day = smoothstep(-.17, .14, cosine);
  float diffuse = .78 + .22 * smoothstep(.0, .62, cosine);
  if (terrainStrength > 0. && land > 0.) {
    float strength = terrainStrength * land;
    if (terrainView) {
      base = mix(base, shadeHighlands(base, point, uv, dx, dy, sunDirection, land), min(terrainStrength, 1.));
      if (highlandRect.z > 0.) strength *= .42;
    }
    diffuse += terrainLight(point, uv, dx, dy, sunDirection) * strength;
  }
  vec3 sunset = vec3(.10, .023, -.045) * (1. - smoothstep(.0, .32, abs(cosine)));
  vec3 dark = base * vec3(.19, .24, .34) + vec3(.008, .016, .034);
  vec3 rgb = mix(dark, base * (diffuse + sunset), day);
  if (nightLights && day < 1. && surfaceMaskReady) {
    vec3 lights = cityGlow(point, eyeDir, uv, dx, dy, land) * lightBrightness;
    // At street scale the resolved building windows and road lamps take
    // over from the deliberately enlarged light points of the overview.
    if (terrainView && cityBlocks) lights *= 1. - .53 * smoothstep(72., 235., globeZoom);
    rgb += lights * ((1. - day) / (1. + .44 * lights.r));
    if (oceanReflection && coastalReflection > 0. && land < 1. && lightBrightness > 0. && ice < .99) {
      vec3 reflection = coastalLights(point, eyeDir, uv, dx, dy);
      rgb += reflection * ((1. - day) * (1. - land) * (1. - ice) * coastalReflection * lightBrightness);
    }
  }
  if (oceanReflection && land < 1. && cosine > -.10 && ice < .99) {
    rgb += oceanGlint(point, sunDirection, eyeDir, waveSeconds, pixelRadius, lake, shore, drift) * (1. - land) * (1. - ice);
  }
  return rgb;
}

void main() {
  vec2 p = screen * viewportScale;
  float radiusSquared = dot(p, p);
  float radius = sqrt(radiusSquared);
  float edge = max(length(vec2(dFdx(radius), dFdy(radius))) * 1.35, .0018);
  float cover = 1. - smoothstep(1. - edge, 1. + edge, radius);

  vec3 point = camera * normalize(vec3(p, sqrt(max(0., 1. - radiusSquared))));
  vec3 eyeDir = camera[2];
  float range = 1.;
  float altitude = 0.;
  if (terrainView) {
    float depth = texelFetch(terrainDepth, ivec2(gl_FragCoord.xy), 0).r;
    cover = depth < 1. ? 1. : 0.;
    vec3 ray = terrainRay(p);
    range = terrainRange(depth);
    vec3 position = terrainEye + ray * range;
    altitude = clamp((length(position) - 1.) / max(heightScale,.00001),0.,1.) * 9000.;
    point = normalize(position);
    eyeDir = -normalize(ray);
  }
  float lon = dot(point.xz, point.xz) < 1e-12 ? 0. : atan(point.x, point.z);
  float lat = asin(clamp(point.y, -1., 1.));
  vec2 uv = vec2(.5 + lon / (2. * PI), .5 - lat / PI);
  vec2 dx = dFdx(uv), dy = dFdy(uv);
  // Longitude wraps at the antimeridian. Near the poles, limiting the
  // longitude footprint keeps unrelated latitudes from entering the mip filter.
  dx.x -= round(dx.x);
  dy.x -= round(dy.x);
  float footprint = .5 * max(length(dFdx(point)), length(dFdy(point)));
  dx.x = clamp(dx.x, -footprint, footprint);
  dy.x = clamp(dy.x, -footprint, footprint);
  if (terrainView) {
    // Adjacent fragments may lie on separate ridges. Don't let a depth
    // discontinuity pull distant ocean or country colours into the skyline.
    float texel = .0018 * max(1., range) / max(1., globeZoom);
    vec2 limit = vec2(1. / max(.1, length(point.xz)), 2.) * texel;
    dx = clamp(dx, -limit, limit);
    dy = clamp(dy, -limit, limit);
  }
  vec3 sky = vec3(0.);
  if (litGlobe && cover < 1.) sky = spaceColor(p, sunDirection, cinematic);
  vec3 aurora = litGlobe ? polarLight(p) : vec3(0.);
  if (litGlobe && cover <= 0.) {
    sky += aurora;
    color = vec4(cinematic ? cinemaOptics(sky, p, sunDirection, exposure, flare) : sky, 1.);
    return;
  }
  if (!terrainView && radius > 1.065) {
    color = vec4(0.);
    return;
  }
  vec4 surface = refineSurface(point, textureGrad(world, uv, dx * .70, dy * .70));
  // Both canvases use premultiplied alpha. Water stays transparent until it
  // is composited here, at the resolution of the current viewport.
  vec3 rgb = surface.rgb;
  float seaDepth = -1.;
  vec3 oceanColor = vec3(.23, .37, .48);
  if (oceanMode != 0) {
    float water = litGlobe && oceanReflection ? smoothstep(.75, 3.5, globeZoom) : 0.;
    oceanColor = oceanSurface(uv, dx, dy, water, seaDepth);
    rgb += (1. - surface.a) * oceanColor;
  }
  if (litGlobe) {
    vec2 mask = surfaceMaskReady ? textureGrad(surfaceLandMap, uv, dx, dy).rg : vec2(0.);
    float land = smoothstep(.14, .80, mask.r);
    float lake = mask.g;
    if (localShore && terrainView && fineStrength > 0.) {
      vec2 fine = samplePatch(selectedMap, fineCamera, fineScale, fineStrength, point, vec4(land, lake, 0., 0.)).rg;
      land = fine.r;
      lake = fine.g;
    }
    Shore coast = resolveShore(rgb, land, surface, oceanColor, uv, dx, dy);
    lake = mix(lake, (1. - coast.marine) * (1. - land), coast.weight);
    vec4 bank = vec4(0.);
    bool maskReady = surfaceMaskReady || localShore || coast.weight > 0.;
    if (terrainView && maskReady && (land < 1. || landBlend > 0.)) {
      bank = bankCoverage(point, uv, coast);
      if (land < 1.) {
        vec3 water = waterPigment(rgb, point, bank.xy, lake, footprint, seaDepth);
        rgb = mix(rgb, water, 1. - land);
      }
    }
    if (land > 0.) {
      if (landBlend > 0.) {
        rgb = mix(rgb, landMaterial(rgb, point, uv, dx, dy, land, altitude), landBlend);
        if (bank.w > .004) rgb = wetShore(rgb, point, uv, dx, dy, footprint, altitude, bank.zw, coast.weight, land);
      }
      rgb = seasonalLand(rgb, point, uv, dx, dy, footprint, altitude, land);
    }
    float ice = 0.;
    vec3 drift = vec3(0.);
    if (land < 1. && maskReady) {
      ice = frozenWater(rgb,point,lake,bank.xy,footprint,1. - land);
      float marine = max(0.,1. - land - lake) * (1. - ice);
      if (marine > .001) {
        rgb = mix(rgb,currentSurface(rgb,point,footprint,drift),marine);
        rgb = sedimentPlume(rgb,point,marine,footprint,drift);
      }
    }
    rgb = lightSurface(rgb, point, eyeDir, uv, dx, dy, footprint, land, lake, bank.x, ice, drift);
    if (terrainView && riverPatch && fineStrength > 0.) {
      float riverLand = maskReady ? land : 1.;
      vec3 stream = riverWater(rgb, point, eyeDir, uv, dx, dy, footprint, riverLand, coast);
      rgb = mix(stream, rgb, max(ice,lake * (1. - coast.weight)));
    }
    if (terrainView && valleyFog > 0.) rgb = valleyMist(rgb, point, eyeDir, range, uv);
    if (cloudDensity > 0.) {
      float density = terrainView ? cloudDensity * (1. - .88 * smoothstep(3., 15., globeZoom)) : cloudDensity;
      rgb = weatherSurface(rgb, point, sunDirection, eyeDir, cloudSeconds, density, storms, globeZoom, range, land);
    }
    rgb = terrainView ? terrainAtmosphere(rgb, point, eyeDir, range, sunDirection)
                      : atmosphere(rgb, p, point, sunDirection);
  }
  if (selectedMapActive) {
    float selected = textureGrad(selectedMap, uv, dx, dy).r;
    if (previewColor.a > 0.) {
      // Outline the union in screen pixels. Adjacent selected parcels share
      // one mask so no internal administrative lines are introduced.
      float l = textureGrad(selectedMap, uv - dx, dx, dy).r;
      float r = textureGrad(selectedMap, uv + dx, dx, dy).r;
      float t = textureGrad(selectedMap, uv - dy, dx, dy).r;
      float b = textureGrad(selectedMap, uv + dy, dx, dy).r;
      float hi = max(selected, max(max(l, r), max(t, b)));
      float lo = min(selected, min(min(l, r), min(t, b)));
      float rim = smoothstep(.20, .78, hi - lo);
      vec3 line = mix(vec3(.04, .11, .18), vec3(1., .96, .84), smoothstep(.15, .56, selected));
      rgb = mix(rgb, previewColor.rgb, surface.a * smoothstep(.02, .90, selected));
      rgb = mix(rgb, line, .90 * rim * surface.a);
    } else {
      rgb = mix(rgb, vec3(.31, .84, 1.), .46 * selected);
    }
  }
  if (litGlobe) {
    rgb = mix(sky, rgb, cover) + aurora;
    color = vec4(cinematic ? cinemaOptics(rgb, p, sunDirection, exposure, flare) : rgb, 1.);
    return;
  }
  // Soften the foreshortened limb while retaining the palette in the interior.
  float grazing = 1. - sqrt(max(0., 1. - radiusSquared));
  float limb = smoothstep(.48, 1., grazing);
  vec3 air = vec3(.52, .67, .80);
  rgb = mix(rgb * (1. - .18 * limb), air, .23 * limb * limb);
  float haze = .16 * exp(-max(radius - 1., 0.) * 87.) * (1. - cover);
  color = vec4(rgb * cover + air * haze, cover + haze);
}`;

function linkProgram(gl, vertex, fragment) {
  const program = gl.createProgram();
  if (!program) throw new Error("Globe display program could not be allocated.");
  const shaders = [];
  let owned = true;
  function dispose() {
    if (!owned) return;
    owned = false;
    for (const shader of shaders) gl.deleteShader(shader);
    gl.deleteProgram(program);
  }
  try {
    for (const [type, source] of [[gl.VERTEX_SHADER, vertex], [gl.FRAGMENT_SHADER, fragment]]) {
      const shader = gl.createShader(type);
      if (!shader) throw new Error("Globe display shader could not be allocated.");
      shaders.push(shader);
      gl.shaderSource(shader, source);
      gl.compileShader(shader);
      gl.attachShader(program, shader);
    }
    gl.linkProgram(program);
  } catch (error) {
    dispose();
    throw error;
  }
  function finish() {
    if (!owned) throw new Error("Globe display program is no longer available.");
    try {
      if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
        const compilerLog = shaders.map((shader) => gl.getShaderInfoLog(shader)).filter(Boolean).join("\n");
        throw new Error(compilerLog || gl.getProgramInfoLog(program) || "Globe display program could not be linked.");
      }
      for (const shader of shaders) gl.deleteShader(shader);
      owned = false;
      return program;
    } catch (error) {
      dispose();
      throw error;
    }
  }
  return { program, finish, dispose };
}

function createProgram(gl, vertex = VERTEX_SHADER, fragment = FRAGMENT_SHADER) {
  return linkProgram(gl, vertex, fragment).finish();
}

// A cold link of the full terrain shader can take seconds. Start it while
// collecting the snapshot. Reading LINK_STATUS before completion would block
// input and painting, including the button that cancels the preview.
export function startGlobeProgram(gl) {
  const parallel = gl.getExtension("KHR_parallel_shader_compile");
  if (!parallel) return null;
  const job = linkProgram(gl, VERTEX_SHADER, FRAGMENT_SHADER);
  const startedAt = performance.now();
  let complete = false;
  try {
    gl.flush();
  } catch (error) {
    job.dispose();
    throw error;
  }
  return {
    dispose: job.dispose,
    finish: job.finish,
    async wait(signal) {
      for (;;) {
        signal?.throwIfAborted();
        if (gl.isContextLost()) throw new Error("Globe display context was lost.");
        if (complete || gl.getProgramParameter(job.program, parallel.COMPLETION_STATUS_KHR)) {
          complete = true;
          return;
        }
        if (performance.now() - startedAt >= PROGRAM_WAIT_LIMIT_MS) throw new Error("Globe display program did not finish linking.");
        await new Promise(resolve => setTimeout(resolve, signal ? 24 : 100));
      }
    },
  };
}

function estimateTextureBytes(width, height) {
  let pixels = width * height;
  while (width > 1 || height > 1) {
    width = Math.max(1, Math.floor(width / 2));
    height = Math.max(1, Math.floor(height / 2));
    pixels += width * height;
  }
  return pixels * 4;
}

function getGesture(pointers) {
  if (pointers.size === 1) return { point: pointers.values().next().value, distance: 0 };
  const [[ax, ay], [bx, by]] = pointers.values();
  return { point: [(ax + bx) / 2, (ay + by) / 2], distance: Math.hypot(ax - bx, ay - by) };
}

// Use the actual preview canvas once. A disposable probe would take a
// second context on machines that already have very little GPU headroom.
export function acquireGlobeContext(canvas) {
  try {
    const gl = canvas.getContext("webgl2", {
      alpha: true, antialias: false, premultipliedAlpha: true, depth: true, stencil: false,
      preserveDrawingBuffer: false,
    });
    return gl && !gl.isContextLost() ? gl : null;
  } catch {
    return null;
  }
}

export function createGlobeView(canvas, {
  context = acquireGlobeContext(canvas),
  preparedProgram = null,
  onError = () => {}, onZoom = () => {}, onHover, onPick, onSelectArea, getSelectionShape, center, snapshot, overlay, brush,
} = {}) {
  const view = canvas.ownerDocument.defaultView;
  const gl = context;
  if (!gl || gl.isContextLost()) throw new Error("Globe preview requires an available WebGL2 context.");

  const camera = createGlobeCamera(center);
  const standardFilm = createGlobeCinema(camera), terrainFilm = createGlobeCinema(camera, "orbit");
  let film = standardFilm;
  const playback = new EventTarget();
  const reducedMotion = view.matchMedia?.("(prefers-reduced-motion: reduce)");
  let zoomMotion = null;
  const orientation = new Float32Array(9);
  const maxTextureSize = gl.getParameter(gl.MAX_TEXTURE_SIZE);
  const compactDisplay = view.navigator?.deviceMemory <= 4 || maxTextureSize < 4096;
  const [maxViewportWidth, maxViewportHeight] = gl.getParameter(gl.MAX_VIEWPORT_DIMS);
  const program = preparedProgram ? preparedProgram.finish() : createProgram(gl);
  const terrainUniform = gl.getUniformLocation(program, "terrainView");
  const cityBlocksUniform = gl.getUniformLocation(program, "cityBlocks");
  const vegetationUniform = gl.getUniformLocation(program, "vegetation");
  const viewportScale = gl.getUniformLocation(program, "viewportScale");
  const cameraUniform = gl.getUniformLocation(program, "camera");
  const world = gl.getUniformLocation(program, "world");
  const selectedMapActive = gl.getUniformLocation(program, "selectedMapActive");
  const previewUniform = gl.getUniformLocation(program, "previewColor");
  const resources = Symbol("globe-view");
  const events = new AbortController();
  const pointers = new Map();
  const originalTouchAction = canvas.style.touchAction;
  let texture = null;
  let textureBytes = 0;
  let backingBytes = 0;
  let frame = null;
  let disposed = false;
  let resizeObserver = null;
  let resolutionQuery = null;
  let environment, ocean, detail, annotations, viewChanged = false, labelsChanged = false;
  const layers = { labels: true, transport: true };
  let picker, highlights, scene, hoverFrame, hoverPosition, hovered, tap, marquee, areaJob;
  let pointerPosition;
  let stroke = null, spaceHeld = false;
  let selection, subset, previewColor = null, previewRgb = null;
  let brushLayer, brushColors, brushFrame;
  let mountain, previousPose, terrainPose, exaggeration = 6, riverSurface = true;
  let detailedShore = true, plumeViews = [];
  let sites, focusedMonument;
  const scenery = { buildings: true, landmarks: true, placeLabels: true, vegetation: true };
  const terrainEvents = new EventTarget();

  function terrainChanged() {
    requestRender();
    terrainEvents.dispatchEvent(new Event("change"));
  }

  const terrain = {
    get monuments() { return snapshot?.monuments || []; },
    get waterViews() { return [...(snapshot?.waterViews || []), ...plumeViews]; },
    get scenery() { return { ...scenery }; },
    setScenery(key, value) {
      if (disposed || !Object.hasOwn(scenery, key) || scenery[key] === value) return;
      scenery[key] = !!value;
      terrainChanged();
    },
    get active() { return camera.terrain; },
    get status() { return mountain?.status || "idle"; },
    get pitch() { return camera.pitch; },
    get bearing() { return camera.bearing; },
    get exaggeration() { return exaggeration; },
    get hasRivers() { return !!snapshot?.rivers?.lines.length; },
    get supportsShore() { return !snapshot?.regional && !(globalThis.navigator?.deviceMemory <= 4); },
    get detailedShore() { return detailedShore; },
    setDetailedShore(enabled) {
      if (disposed || detailedShore === enabled) return;
      detailedShore = enabled;
      terrainChanged();
    },
    get riverSurface() { return riverSurface; },
    setRiverSurface(enabled) {
      if (disposed || riverSurface === enabled) return;
      riverSurface = enabled;
      terrainChanged();
    },
    changes: terrainEvents,
    setActive(enabled) {
      if (disposed || enabled === camera.terrain) return;
      pauseCinema();
      zoomMotion = tap = null;
      interruptInteraction();
      if (enabled) {
        previousPose = camera.capturePose();
        camera.setTerrain(true);
        if (terrainPose) camera.setPose(terrainPose);
        else camera.zoomTo(Math.max(5, camera.zoom));
        film = terrainFilm;
        sites = createTerrainSites(gl, createProgram, snapshot, terrainChanged);
        mountain = createGlobeTerrain(gl, program, createProgram, () => {
          updateResourceBudget();
          terrainChanged();
        }, maxTextureSize < 4096);
        mountain.load();
      } else {
        terrainPose = camera.capturePose();
        camera.setTerrain(false);
        camera.setPose(previousPose);
        film = standardFilm;
        sites?.dispose();
        sites = null;
        mountain.dispose();
        mountain = null;
        if (camera.zoom < 1.35) detail?.releaseCloseUp();
        updateResourceBudget();
      }
      onZoom(camera.zoom);
      terrainChanged();
    },
    setAngles(pitch, bearing) {
      if (!camera.terrain || disposed) return;
      pauseCinema();
      if (camera.setAngles(pitch, bearing)) terrainChanged();
    },
    setExaggeration(amount) {
      if (!camera.terrain || disposed || !Number.isFinite(amount)) return;
      exaggeration = Math.min(24, Math.max(1, amount));
      terrainChanged();
    },
    frame(longitude, tilt, zoom, pitch, bearing, localMinutes = 900, monumentId) {
      if (!camera.terrain || disposed || ![longitude, tilt, zoom, pitch, bearing].every(Number.isFinite)) return;
      pauseCinema();
      zoomMotion = null;
      focusedMonument = monumentId;
      camera.setPose({ longitude, tilt, zoom, pitch, bearing });
      environment.update({ mode: "manual", minutes: (Math.round(localMinutes - longitude * 4) + 1440) % 1440 });
      onZoom(camera.zoom);
      terrainChanged();
    },
  };

  function updateResourceBudget() {
    if (textureBytes || backingBytes) {
      pageResourceBudget.update(resources, {
        gpuTextures: textureBytes + backingBytes + (mountain?.bytes || 0) + (environment?.bytes || 0) + (ocean?.bytes || 0) + (detail?.bytes || 0)
          + (selection?.bytes || 0) + (subset?.bytes || 0) + (sites?.bytes || 0),
        bitmaps: (annotations ? backingBytes / 2 : 0) + (highlights?.bytes || 0) + (brushLayer?.bytes || 0),
      });
    }
  }

  function drawBrush() {
    if (brushFrame != null) view.cancelAnimationFrame(brushFrame);
    brushFrame = null;
    if (!scene || !picker || (!brushColors?.size && !brushLayer)) return;
    brushLayer ||= createGlobeBrushOverlay(canvas);
    const bytes = brushLayer.bytes;
    brushLayer.draw(camera.terrain ? null : scene, picker, brushColors);
    if (bytes !== brushLayer.bytes) updateResourceBudget();
  }

  // A moving brush only repaints its own layer. The camera and WebGL scene
  // stay untouched until the pointer moves the globe or a fresh bake arrives.
  function setBrushColors(colors) {
    if (disposed) return;
    brushColors = colors;
    if (brushFrame == null) brushFrame = view.requestAnimationFrame(drawBrush);
  }

  function drawHighlights() {
    if (!scene || !highlights) return;
    const bytes = highlights.bytes;
    const active = camera.terrain ? null : subset || selection;
    highlights.draw(scene, active?.vectors || [], hovered?.feature, previewColor, active?.water);
    if (bytes !== highlights.bytes) updateResourceBudget();
  }

  // Bound the cost of rotation even when a whole country is selected. Large
  // sets use one cancellable geographic mask shared across all camera angles.
  async function bakeSelection(mask, features) {
    const { signal } = mask.job;
    const width = Math.min(maxTextureSize, globalThis.navigator?.deviceMemory <= 4 ? 2048 : 4096);
    const owner = Symbol("globe-selection");
    pageResourceBudget.update(owner, { bitmaps: width * width * 2 });
    let surface;
    try {
      const entries = features.map(feature => ({ feature, fillColor: "#fff", stroke: true }));
      for (const feature of mask.water) entries.push({ feature, fillColor: "#fff", oceanSurface: true });
      surface = await bakeGlobe({ entries }, { width, depth: true, signal });
      if (signal.aborted || gl.isContextLost()) return;
      gl.useProgram(program);
      mask.texture = gl.createTexture();
      if (!mask.texture) throw new Error("Selection mask allocation failed.");
      gl.activeTexture(gl.TEXTURE0 + 7);
      gl.bindTexture(gl.TEXTURE_2D, mask.texture);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
      gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, true);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.R8, gl.RED, gl.UNSIGNED_BYTE, surface);
      gl.generateMipmap(gl.TEXTURE_2D);
      gl.activeTexture(gl.TEXTURE0);
      if (gl.getError() !== gl.NO_ERROR) throw new Error("Could not upload selection mask.");
      gl.uniform1i(gl.getUniformLocation(program, "selectedMap"), 7);
      mask.bytes = estimateTextureBytes(width, width / 2) / 4;
      updateResourceBudget();
      queueFrame();
    } catch (error) {
      if (signal.aborted) return;
      gl.activeTexture(gl.TEXTURE0);
      if (mask.texture) gl.deleteTexture(mask.texture);
      mask.texture = null;
      console.warn("[globe] Falling back to vector selection.", error);
      mask.vectors = features;
      drawHighlights();
    } finally {
      if (surface) surface.width = surface.height = 0;
      pageResourceBudget.release(owner);
    }
  }

  function releaseMask(mask) {
    mask?.job?.abort();
    if (mask?.texture && !gl.isContextLost()) gl.deleteTexture(mask.texture);
  }

  function createMask(ids, forPreview = false) {
    const features = [];
    for (const id of ids) {
      const feature = picker.byId.get(id);
      if (feature) features.push(feature);
    }
    const water = features.length ? picker.waterMasks(ids) : [];
    // A coastal mask can contain thousands of holes. Keep ordinary clicks
    // immediate, but rasterize such masks before using them to clip a preview.
    const complexWater = features.length <= 64
      && (water.length > 64 || water.some(polygon => polygon.coordinates.length > 128));
    const mask = { ids, water, vectors: features, complexWater };
    if (features.length > 64 || (forPreview && complexWater)) {
      mask.vectors = [];
      mask.job = new AbortController();
      bakeSelection(mask, features);
    }
    return mask;
  }

  function sameIds(mask, ids) {
    if (!mask || mask.ids.size !== ids.size) return false;
    for (const id of ids) if (!mask.ids.has(id)) return false;
    return true;
  }

  function setSelection(ids, preview = null, force = false) {
    if (disposed || !picker) return;
    cancelArea();
    const next = new Set(ids);
    const color = preview?.focus?.kind === "unchanged" ? null : normalizeHexColor(preview?.color);
    const previewIds = preview?.focus?.featureIds ?? (color ? preview.featureIds : null);
    const changed = previewIds ? new Set(previewIds.filter(id => next.has(id))) : null;
    const previous = subset || selection;
    if (force || !sameIds(selection, next)) {
      releaseMask(selection);
      selection = createMask(next);
    }
    // Keep the original mask for instant cancellation. Reuse it for full
    // transfers, and recolor an unchanged subset without rasterizing again.
    if (!changed || (changed.size === next.size && (!color || !selection.complexWater))) {
      releaseMask(subset);
      subset = null;
    } else if (force || !sameIds(subset, changed)) {
      releaseMask(subset);
      subset = createMask(changed, true);
    }
    const active = subset || selection;
    updateResourceBudget();
    if (active === previous && previewColor === color) return;
    previewColor = color;
    previewRgb = hexToRgb(color);
    if (previous?.texture || active.texture) queueFrame();
    drawHighlights();
  }

  function playbackChanged() {
    requestRender();
    playback.dispatchEvent(new Event("change"));
  }

  function pauseCinema() {
    if (!film.playing) return;
    film.stop();
    playbackChanged();
  }

  const cinema = {
    playback, stop: pauseCinema,
    start(mode, speed) {
      if (disposed || !environment.settings.cinema || !film.start(mode, speed)) return false;
      zoomMotion = null;
      playbackChanged();
      return true;
    },
    addWaypoint() {
      pauseCinema();
      zoomMotion = null;
      return film.addWaypoint();
    },
    clearWaypoints() {
      pauseCinema();
      film.clearWaypoints();
    },
    get count() { return film.count; },
    get playing() { return film.playing; },
  };

  function render(time) {
    frame = null;
    if (disposed || !texture || gl.isContextLost()) return;
    const width = canvas.clientWidth;
    const height = canvas.clientHeight;
    if (!width || !height) return;
    if (film.playing && !canvas.ownerDocument.hidden) {
      const zoom = camera.zoom;
      if (film.advance(time)) viewChanged = true;
      if (zoom !== camera.zoom) onZoom(camera.zoom);
      if (film.playing) queueFrame();
      else playbackChanged();
    }
    if (zoomMotion) advanceZoom(time);
    if (marquee && (scene.width !== width || scene.height !== height)) cancelArea();
    // Supersample thin silhouettes on 1x displays. Do not raise the pixel
    // budget on high DPI or compact devices.
    const minDpr = camera.terrain && !mountain.compact ? 1.5 : 1;
    const dpr = Math.min(Math.max(minDpr, view.devicePixelRatio || 1), compactDisplay ? 1 : MAX_DEVICE_PIXEL_RATIO,
      maxViewportWidth / width, maxViewportHeight / height, Math.sqrt(MAX_VIEWPORT_PIXELS / (width * height)));
    const pixelWidth = Math.max(1, Math.floor(width * dpr));
    const pixelHeight = Math.max(1, Math.floor(height * dpr));
    if (canvas.width !== pixelWidth || canvas.height !== pixelHeight || !backingBytes) {
      canvas.width = pixelWidth;
      canvas.height = pixelHeight;
      // Colour, composited copy and the depth buffer for instanced buildings.
      backingBytes = pixelWidth * pixelHeight * 12;
      updateResourceBudget();
    }
    const diameter = Math.min(width, height) * GLOBE_DIAMETER_RATIO * camera.zoom;
    gl.viewport(0, 0, pixelWidth, pixelHeight);
    gl.useProgram(program);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, texture);
    gl.uniform1i(world, 0);
    gl.uniform2f(viewportScale, width / diameter, height / diameter);
    gl.uniformMatrix3fv(cameraUniform, false, camera.writeMatrix(orientation));
    const before = mountain?.bytes;
    const terrainReady = mountain?.render(orientation, camera, exaggeration, {
      w: pixelWidth, h: pixelHeight, sx: width / diameter, sy: height / diameter,
    }, viewChanged, environment.maskReady);
    if (before !== mountain?.bytes) updateResourceBudget();
    gl.uniform1i(terrainUniform, terrainReady ? 1 : 0);
    const mask = camera.terrain ? null : subset || selection;
    gl.uniform1i(selectedMapActive, mask?.texture ? 1 : 0);
    if (mask?.texture) {
      gl.activeTexture(gl.TEXTURE0 + 7);
      gl.bindTexture(gl.TEXTURE_2D, mask.texture);
      gl.activeTexture(gl.TEXTURE0);
      if (previewRgb) gl.uniform4f(previewUniform, previewRgb.r / 255, previewRgb.g / 255, previewRgb.b / 255, 1);
      else gl.uniform4f(previewUniform, 0, 0, 0, 0);
    }
    const rotation = film.mode === "rotation" ? film.rotationDelta : null;
    const sun = environment.bind(time, camera.zoom, orientation, Math.hypot(width, height) / diameter,
      camera.terrain, rotation, !camera.terrain || riverSurface);
    const surfaceState = detail?.bind(camera.zoom, terrainReady);
    gl.uniform1i(vegetationUniform, scenery.vegetation);
    gl.uniform1i(cityBlocksUniform, scenery.buildings && !!sites?.ready);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    if (terrainReady && sun && sites) {
      const previousBytes = sites.bytes;
      const projection = mountain.projection;
      sites.draw({
        ...surfaceState, ...projection, heightScale: projection.height, cells: mountain.cells,
        highlandRect: mountain.highlandRect, compact: mountain.compact, camera: orientation,
        maskReady: environment.maskReady, width: pixelWidth, height: pixelHeight,
        cssWidth: width, cssHeight: height, sx: width / diameter, sy: height / diameter, zoom: camera.zoom,
        sun, lightBrightness: environment.settings.lightBrightness, nightLights: environment.settings.lights,
        cinematic: environment.settings.cinema, focusedMonument,
      }, scenery);
      gl.useProgram(program);
      if (sites.bytes !== previousBytes) updateResourceBudget();
    }
    if (layers.lit !== environment.lit) {
      layers.lit = environment.lit;
      if (camera.terrain) viewChanged = true;
      labelsChanged = true;
    }
    if (viewChanged || labelsChanged) {
      if (!overlay?.hidden) annotations?.draw(orientation, width, height, diameter / 2, camera.zoom, pixelWidth, pixelHeight, layers);
      labelsChanged = false;
    }
    if (viewChanged) {
      viewChanged = false;
      scene = { matrix: orientation, width, height, radius: diameter / 2 };
      drawBrush();
      drawHighlights();
      if (!film.playing) {
        // An oblique view reaches farther away from the target, especially
        // along the horizon. Widen the refinement patch at steep pitches.
        const scale = camera.terrain ? 1 + .78 * Math.sin(camera.pitch * Math.PI / 180) : 1;
        detail?.schedule(orientation, pixelWidth, pixelHeight, diameter * dpr / (2 * scale), camera.zoom,
          camera.terrain && riverSurface && environment.lit,
          camera.terrain && detailedShore && environment.lit, camera.terrain, scenery.buildings);
      }
    }
  }

  function requestRender() {
    clearHover();
    viewChanged = true;
    queueFrame();
  }

  function queueFrame() {
    if (!disposed && texture && frame === null) frame = view.requestAnimationFrame(render);
  }

  function setLayerVisible(layer, visible) {
    if (disposed || layers[layer] === visible) return;
    clearHover();
    layers[layer] = visible;
    if (layer === "transport") detail?.setTransportVisible(visible);
    if (annotations) overlay.hidden = !(layers.labels || (layers.transport && snapshot.annotations.points.length));
    labelsChanged = true;
    queueFrame();
  }

  function setTexture(source) {
    if (disposed || gl.isContextLost()) throw new Error("Globe display is unavailable.");
    const { width, height } = source ?? {};
    if (!Number.isSafeInteger(width) || !Number.isSafeInteger(height) ||
        height <= 0 || width !== height * 2 || width > maxTextureSize) {
      throw new RangeError("Globe display requires a supported 2:1 texture.");
    }
    const nextTexture = gl.createTexture();
    if (!nextTexture) throw new Error("Globe texture could not be allocated.");
    try {
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, nextTexture);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.REPEAT);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
      gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
      gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, true);
      gl.pixelStorei(gl.UNPACK_COLORSPACE_CONVERSION_WEBGL, gl.NONE);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, gl.RGBA, gl.UNSIGNED_BYTE, source);
      gl.generateMipmap(gl.TEXTURE_2D);
      const error = gl.getError();
      if (error !== gl.NO_ERROR) throw new Error(`Globe texture upload failed (WebGL error ${error}).`);
    } catch (error) {
      gl.deleteTexture(nextTexture);
      throw error;
    }
    if (texture) gl.deleteTexture(texture);
    texture = nextTexture;
    textureBytes = estimateTextureBytes(width, height);
    updateResourceBudget();
    requestRender();
  }

  function refreshTexture() {
    updateResourceBudget();
    queueFrame();
  }

  function makeDetail(source) {
    return createGlobeDetail(gl, program, { snapshot: source, ocean, maxSize: maxTextureSize, onChange: refreshTexture });
  }

  function attachSnapshot(prepared) {
    plumeViews = bindGlobeSediment(gl, program, snapshot?.regional ? null : snapshot?.rivers);
    if (snapshot) {
      detail = prepared || makeDetail(snapshot);
      detail.setTransportVisible(layers.transport);
      if (onHover || onPick || onSelectArea || brush) {
        picker = createGlobePicker(snapshot);
        highlights ||= createGlobeHighlights(canvas);
      }
    }
    if (overlay && snapshot?.annotations) {
      annotations = createGlobeAnnotations(overlay, snapshot.annotations);
      overlay.hidden = !(layers.labels || (layers.transport && snapshot.annotations.points.length));
    }
  }

  // Territory changes keep the geographic frame, bathymetry and camera. Only
  // replace the current scene once its new base texture has uploaded.
  async function refresh(nextSnapshot, source, signal) {
    let prepared;
    try {
      // Keep the previous detailed map and live strokes on screen until
      // their replacement is ready, even when the world bake finishes first.
      const patch = detail?.readyView;
      if (signal && patch && camera.zoom >= 1.35) {
        prepared = makeDetail(nextSnapshot);
        try {
          await prepared.prepare(patch, signal);
        } catch (error) {
          if (signal.aborted) throw error;
          prepared.dispose();
          prepared = null;
          console.warn("[globe] Retrying detail on the next frame.", error);
        }
      }
      signal?.throwIfAborted();
      setTexture(source);
      detail?.dispose();
      annotations?.dispose();
      snapshot = nextSnapshot;
      attachSnapshot(prepared);
      setSelection(selection?.ids, null, true);
      updateResourceBudget();
    } finally {
      if (prepared && prepared !== detail) prepared.dispose();
    }
  }

  // Interpolate magnification in log space. Keep a single target for a run of
  // wheel ticks, but reverse immediately from the currently displayed scale.
  function zoomBy(factor, anchor = null) {
    if (disposed || !texture || stroke || marquee || !Number.isFinite(factor) || factor <= 0 || factor === 1) return false;
    pauseCinema();
    const start = camera.zoom;
    const continuing = zoomMotion && (zoomMotion.target - start) * (factor - 1) > 0;
    const base = continuing ? zoomMotion.target : start;
    const target = Math.min(camera.terrain ? GLOBE_TERRAIN_MAX_ZOOM : GLOBE_MAX_ZOOM, Math.max(GLOBE_MIN_ZOOM, base * factor));
    if (continuing && target === base) return false;
    // High-frequency trackpads can emit another event before every RAF.
    // Never move the start past the last displayed frame while retargeting.
    const startTime = continuing ? (zoomMotion.frameTime ?? zoomMotion.startTime) : performance.now();
    zoomMotion = null;
    if (target === start) return false;
    zoomMotion = { start, target, anchor, startTime };
    requestRender();
    return true;
  }

  function advanceZoom(time) {
    const { start, target, anchor, startTime } = zoomMotion;
    const progress = reducedMotion?.matches || !Number.isFinite(time) ? 1
      : Math.min(1, Math.max(0, (time - startTime) / ZOOM_DURATION_MS));
    const next = progress === 1 ? target : start * (target / start) ** (1 - (1 - progress) ** 3);
    const ratio = start / camera.zoom;
    if (camera.zoomTo(next, anchor && [anchor[0] * ratio, anchor[1] * ratio])) {
      viewChanged = true;
      onZoom(camera.zoom);
    }
    if (progress === 1) zoomMotion = null;
    else {
      zoomMotion.frameTime = Math.max(time, startTime);
      queueFrame();
    }
  }

  function reset() {
    if (disposed || stroke || marquee) return;
    zoomMotion = null;
    pauseCinema();
    camera.reset();
    if (camera.terrain) terrainChanged();
    else requestRender();
    onZoom(camera.zoom);
  }

  function startPointer(event) {
    if (!texture || pointers.size >= 2 || event.button !== 0) return;
    pauseCinema();
    // Edits and hit tests start from the frame under the pointer.
    zoomMotion = null;
    event.preventDefault();
    canvas.focus({ preventScroll: true });
    canvas.setPointerCapture(event.pointerId);
    clearHover();
    cancelArea(true);
    // A second touch takes both pointers into the existing pinch gesture.
    // Keep the first finger's latest position, but discard its pending paint.
    if (stroke) abortStroke(true);
    const tool = brush?.tool;
    tap = camera.terrain || environment.settings.cinema || pointers.size || tool || spaceHeld ? null : { id: event.pointerId, x: event.clientX, y: event.clientY };
    if (tool && !pointers.size && !spaceHeld && !event.ctrlKey && !event.metaKey && picker && scene) {
      const point = position(event);
      const hit = picker.pick(point.x, point.y, scene, null);
      if (brush.start(hit, { altKey: !!event.altKey })) {
        stroke = { id: event.pointerId, point, lastId: hit?.id, tool, sample: event.altKey || tool === "sample" };
      }
    }
    if (tap && onSelectArea && picker && scene) {
      const requested = getSelectionShape?.();
      const shortcut = event.pointerType === "mouse" && (event.ctrlKey || event.metaKey);
      const type = shortcut && requested !== null ? (event.shiftKey ? "lasso" : "rect") : requested;
      if (type === "rect" || type === "lasso") {
        const { x, y } = position(event);
        marquee = { id: event.pointerId, type, points: [[x, y]], subtract: !!event.altKey };
      }
    }
    pointers.set(event.pointerId, [event.clientX, event.clientY]);
  }

  function abortStroke(keepPointer = false) {
    if (!stroke) return false;
    const { id } = stroke;
    stroke = null;
    if (!keepPointer) {
      pointers.delete(id);
      if (canvas.hasPointerCapture?.(id)) canvas.releasePointerCapture(id);
    }
    brush.cancel();
    return true;
  }

  function moveStroke(event) {
    if (stroke.tool !== brush.tool) return abortStroke();
    const current = stroke;
    const rect = canvas.getBoundingClientRect();
    function visit(point) {
      const x = point.clientX - rect.left, y = point.clientY - rect.top;
      const from = current.point;
      const dx = x - from.x, dy = y - from.y;
      if (!dx && !dy) return;
      // Sample between reports in CSS pixels. Limit work if capture takes the
      // cursor far off the canvas. The eyedropper only needs the latest hit.
      const steps = current.sample ? 1 : Math.min(512, Math.ceil(Math.hypot(dx, dy) / 1.5));
      for (let i = 1; i <= steps && current === stroke; i++) {
        const hit = picker.pick(from.x + dx * i / steps, from.y + dy * i / steps, scene, null);
        if (hit?.id === current.lastId) continue;
        current.lastId = hit?.id;
        brush.move(hit);
      }
      current.point = { x, y };
    }
    if (!current.sample) {
      for (const point of event.getCoalescedEvents?.() || []) visit(point);
    }
    visit(event);
  }

  function setSpaceHeld(held) {
    if (held === spaceHeld) return;
    spaceHeld = held;
    canvas.classList?.toggle("is-rotating", held);
  }

  function interruptInteraction() {
    setSpaceHeld(false);
    abortStroke();
    cancelArea();
  }

  function position(event) {
    const rect = canvas.getBoundingClientRect();
    return { x: event.clientX - rect.left, y: event.clientY - rect.top };
  }

  function removeMarquee() {
    const active = marquee;
    marquee = null;
    if (active?.frame != null) view.cancelAnimationFrame(active.frame);
    active?.preview?.remove();
  }

  function cancelArea(keepPointer = false) {
    const active = marquee;
    const job = areaJob;
    areaJob = null;
    job?.abort();
    if (active) {
      removeMarquee();
      tap = null;
      if (!keepPointer) {
        pointers.delete(active.id);
        if (canvas.hasPointerCapture?.(active.id)) canvas.releasePointerCapture(active.id);
      }
    }
    return !!(active || job);
  }

  function updateMarquee(event) {
    const area = marquee;
    const [startX, startY] = area.points[0];
    function visit(sample) {
      const { x, y } = position(sample);
      if (!area.dragging && Math.hypot(x - startX, y - startY) <= 4) return;
      area.dragging = true;
      if (area.type === "rect") {
        area.points[1] = [x, y];
      } else {
        const [lastX, lastY] = area.points.at(-1);
        if (Math.hypot(x - lastX, y - lastY) < 3) return;
        // Long strokes remain responsive with bounded point and path counts.
        if (area.points.length >= 2000) area.points = area.points.filter((_, i) => i % 2 === 0);
        area.points.push([x, y]);
      }
    }
    if (area.type === "lasso") {
      for (const sample of event.getCoalescedEvents?.() || []) visit(sample);
    }
    visit(event);
  }

  function drawMarquee() {
    const area = marquee;
    if (!area) return;
    area.frame = null;
    if (!area.preview) {
      const doc = canvas.ownerDocument;
      const subtract = area.subtract ? " is-subtract" : "";
      if (area.type === "lasso") {
        const namespace = "http://www.w3.org/2000/svg";
        area.preview = doc.createElementNS(namespace, "svg");
        area.preview.setAttribute("class", "globe-lasso" + subtract);
        area.path = doc.createElementNS(namespace, "path");
        area.preview.append(area.path);
      } else {
        area.preview = doc.createElement("div");
        area.preview.className = "globe-marquee" + subtract;
      }
      area.preview.setAttribute("aria-hidden", "true");
      canvas.after(area.preview);
    }
    if (area.path) {
      area.path.setAttribute("d", `M${area.points.join("L")}Z`);
      return;
    }
    const [[startX, startY], [endX, endY]] = area.points;
    const x = Math.max(0, Math.min(scene.width, endX));
    const y = Math.max(0, Math.min(scene.height, endY));
    Object.assign(area.preview.style, {
      left: Math.min(startX, x) + "px",
      top: Math.min(startY, y) + "px",
      width: Math.abs(startX - x) + "px",
      height: Math.abs(startY - y) + "px",
    });
  }

  function selectArea({ type, points, subtract }) {
    const job = areaJob = new AbortController();
    const { signal } = job;
    picker.selectArea({ type, points }, scene, signal).then(ids => {
      if (signal.aborted) return;
      areaJob = null;
      onSelectArea(ids, { subtract });
    }).catch(error => {
      if (!signal.aborted) onError(error);
    }).finally(() => {
      if (areaJob === job) areaJob = null;
    });
  }

  function hitAt(pos) {
    if (!picker || !scene) return null;
    return picker.pick(pos.x, pos.y, scene, layers.labels && !brush?.tool ? annotations : null);
  }

  function clearHover() {
    if (hoverFrame != null) view.cancelAnimationFrame(hoverFrame);
    hoverFrame = null;
    if (!hovered) return;
    hovered = null;
    onHover?.(null, hoverPosition);
    drawHighlights();
  }

  function updateHover() {
    hoverFrame = null;
    const hit = hitAt(hoverPosition);
    const changed = hit?.id !== hovered?.id;
    hovered = hit;
    if (changed) drawHighlights();
    onHover(hit, hoverPosition);
  }

  function isTap(event) {
    return tap?.id === event.pointerId && Math.hypot(event.clientX - tap.x, event.clientY - tap.y) <= 4;
  }

  function movePointer(event) {
    if (event.pointerType !== "touch") pointerPosition = { clientX: event.clientX, clientY: event.clientY };
    if (!pointers.has(event.pointerId)) {
      if (camera.terrain || environment.settings.cinema || pointers.size || zoomMotion || !onHover || !texture || event.pointerType === "touch") return;
      hoverPosition = position(event);
      if (hoverFrame == null) hoverFrame = view.requestAnimationFrame(updateHover);
      return;
    }
    if (stroke?.id === event.pointerId) {
      pointers.set(event.pointerId, [event.clientX, event.clientY]);
      moveStroke(event);
      return;
    }
    if (marquee?.id === event.pointerId) {
      pointers.set(event.pointerId, [event.clientX, event.clientY]);
      updateMarquee(event);
      if (marquee.dragging && marquee.frame == null) marquee.frame = view.requestAnimationFrame(drawMarquee);
      return;
    }
    if (isTap(event)) return;
    tap = null;
    const previous = getGesture(pointers);
    pointers.set(event.pointerId, [event.clientX, event.clientY]);
    const current = getGesture(pointers);
    const bounds = canvas.getBoundingClientRect();
    const radius = Math.min(bounds.width, bounds.height) * GLOBE_DIAMETER_RATIO * camera.zoom / 2;
    if (radius <= 0) return;
    if (camera.terrain && event.shiftKey && pointers.size === 1) {
      terrain.setAngles(camera.pitch + (previous.point[1] - current.point[1]) * .28,
        camera.bearing + (current.point[0] - previous.point[0]) * .36);
      return;
    }
    const centerX = bounds.left + bounds.width / 2;
    const centerY = bounds.top + bounds.height / 2;
    const project = ([x, y]) => [(x - centerX) / radius, (centerY - y) / radius];
    const anchor = project(current.point);
    const moved = camera.drag(project(previous.point), anchor);
    // A pinch follows the fingers directly, without wheel inertia.
    const scaled = previous.distance >= 1 && current.distance >= 1
      && camera.zoomBy(current.distance / previous.distance, anchor);
    if (scaled) onZoom(camera.zoom);
    if (moved || scaled) requestRender();
  }

  function endPointer(event) {
    if (!pointers.delete(event.pointerId)) return;
    if (stroke?.id === event.pointerId) {
      if (event.type !== "pointerup") return abortStroke();
      moveStroke(event);
      if (stroke) {
        stroke = null;
        brush.end();
      }
      return;
    }
    const released = event.type === "pointerup";
    if (marquee?.id === event.pointerId) {
      const area = marquee;
      if (released) updateMarquee(event);
      removeMarquee();
      if (released && area.dragging) {
        tap = null;
        selectArea(area);
        return;
      }
    }
    const pick = released && isTap(event);
    tap = null;
    if (pick && onPick) {
      const { shiftKey, ctrlKey, metaKey, altKey } = event;
      onPick(hitAt(position(event)), { shiftKey, ctrlKey, metaKey, altKey });
    }
  }

  function wheel(event) {
    event.preventDefault();
    if (!scene || marquee || stroke || pointers.size) return;
    const unit = event.deltaMode === 1 ? WHEEL_LINE_PIXELS : event.deltaMode === 2 ? canvas.clientHeight : 1;
    const pixels = Math.max(-240, Math.min(240, event.deltaY * unit));
    // WheelEvent truncates fractional CSS coordinates in Chromium. Recover
    // the PointerEvent location only when it belongs to the same pixel.
    const precise = pointerPosition && Math.trunc(pointerPosition.clientX) === event.clientX
      && Math.trunc(pointerPosition.clientY) === event.clientY;
    const point = position(precise ? pointerPosition : event);
    const u = (point.x - scene.width / 2) / scene.radius;
    const v = (scene.height / 2 - point.y) / scene.radius;
    zoomBy(Math.exp(-pixels / 500), u * u + v * v <= 1 ? [u, v] : null);
  }

  function keydown(event) {
    if (stroke) {
      if (event.key === "Escape") abortStroke();
      if (event.key !== "Tab") event.preventDefault();
      event.stopPropagation();
      return;
    }
    if (!texture || marquee || event.altKey || event.ctrlKey || event.metaKey || event.isComposing) return;
    if ((brush?.tool || getSelectionShape?.()) && event.key === " ") {
      event.preventDefault();
      event.stopPropagation();
      setSpaceHeld(true);
      return;
    }
    if (event.key.startsWith("Arrow")) {
      pauseCinema();
      zoomMotion = null;
    }
    const step = 12 / camera.zoom;
    switch (event.key) {
      case "ArrowLeft": camera.nudge(-step, 0); break;
      case "ArrowRight": camera.nudge(step, 0); break;
      case "ArrowUp": camera.nudge(0, step); break;
      case "ArrowDown": camera.nudge(0, -step); break;
      case "+":
      case "=": zoomBy(1.25); break;
      case "-": zoomBy(1 / 1.25); break;
      case "Home": reset(); break;
      default: return;
    }
    event.preventDefault();
    event.stopPropagation();
    requestRender();
  }

  function watchResolution() {
    resolutionQuery?.removeEventListener("change", watchResolution);
    resolutionQuery = view.matchMedia?.(`(resolution: ${view.devicePixelRatio}dppx)`);
    resolutionQuery?.addEventListener("change", watchResolution, { once: true });
    requestRender();
  }

  function dispose() {
    if (disposed) return;
    disposed = true;
    film.stop();
    events.abort();
    interruptInteraction();
    resizeObserver?.disconnect();
    resolutionQuery?.removeEventListener("change", watchResolution);
    if (frame !== null) view.cancelAnimationFrame(frame);
    if (hoverFrame != null) view.cancelAnimationFrame(hoverFrame);
    if (brushFrame != null) view.cancelAnimationFrame(brushFrame);
    for (const id of pointers.keys()) {
      if (canvas.hasPointerCapture(id)) canvas.releasePointerCapture(id);
    }
    pointers.clear();
    sites?.dispose();
    mountain?.dispose();
    detail?.dispose();
    environment?.dispose();
    ocean?.dispose();
    annotations?.dispose();
    highlights?.dispose();
    brushLayer?.dispose();
    releaseMask(subset);
    releaseMask(selection);
    canvas.style.touchAction = originalTouchAction;
    canvas.width = 1;
    canvas.height = 1;
    if (!gl.isContextLost()) {
      gl.useProgram(null);
      if (texture) gl.deleteTexture(texture);
      gl.deleteProgram(program);
      gl.getExtension("WEBGL_lose_context")?.loseContext();
    }
    texture = null;
    pageResourceBudget.release(resources);
  }

  try {
    const { signal } = events;
    if (snapshot?.bathymetry) {
      try {
        ocean = createGlobeOcean(gl, program, snapshot.bathymetry, maxTextureSize, refreshTexture);
      } catch (error) {
        console.warn("[globe] Using solid ocean fill.", error);
      }
    }
    environment = createGlobeEnvironment(gl, program, snapshot, refreshTexture, queueFrame, signal);
    canvas.ownerDocument.addEventListener("visibilitychange", () => film.suspend(), { signal });
    reducedMotion?.addEventListener("change", () => {
      if (reducedMotion.matches) pauseCinema();
    }, { signal });
    attachSnapshot();
    if (overlay) {
      canvas.ownerDocument.fonts?.addEventListener("loadingdone", () => {
        annotations?.invalidateFonts();
        labelsChanged = true;
        queueFrame();
      }, { signal });
    }
    canvas.style.touchAction = "none";
    canvas.addEventListener("pointerdown", startPointer, { signal });
    canvas.addEventListener("pointermove", movePointer, { signal });
    canvas.addEventListener("pointerleave", () => {
      pointerPosition = null;
      clearHover();
    }, { signal });
    for (const type of ["pointerup", "pointercancel", "lostpointercapture"]) {
      canvas.addEventListener(type, endPointer, { signal });
    }
    canvas.addEventListener("wheel", wheel, { signal, passive: false });
    canvas.addEventListener("keydown", keydown, { signal });
    if (brush || onSelectArea) {
      canvas.addEventListener("keyup", event => {
        if (event.key === " ") setSpaceHeld(false);
      }, { signal });
      canvas.addEventListener("blur", interruptInteraction, { signal });
      view.addEventListener("blur", interruptInteraction, { signal });
    }
    canvas.addEventListener("webglcontextlost", (event) => {
      event.preventDefault();
      dispose();
      onError(new Error("Globe display lost its WebGL context."));
    }, { signal });
    view.addEventListener("resize", requestRender, { signal });
    if (typeof view.ResizeObserver === "function") {
      resizeObserver = new view.ResizeObserver(requestRender);
      resizeObserver.observe(canvas);
    }
    watchResolution();
    onZoom(camera.zoom);
    return Object.freeze({ setTexture, refresh, setSelection, setBrushColors, cancelStroke: () => abortStroke(),
      cancelArea: () => cancelArea(),
      zoomBy, reset, setLayerVisible, environment, cinema, terrain, dispose, maxTextureSize, depth: !!ocean });
  } catch (error) {
    dispose();
    throw error;
  }
}
