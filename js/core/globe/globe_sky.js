// A single, repeatable volume supplies star positions, colours and galactic dust.
// Sample it by direction so crossing the poles or the date line has no seam.
const NOISE_SIDE = 32;
const SKY_UNIT = 9;

export const SKY_SHADER = `
uniform highp sampler3D skyNoise;
uniform bool skyNoiseReady;
const float SKY_FOCAL_LENGTH = 2.2;
const float SUN_DISK_EDGE = .043;

vec3 starLayer(vec3 ray, float cells, float falloff, bool cinematic) {
  vec3 q = ray * cells;
  vec4 seed = texelFetch(skyNoise, ivec3(floor(q)) & ivec3(${NOISE_SIDE - 1}), 0);
  vec3 offset = fract(q) - (.23 + .54 * seed.xyz);
  float distance2 = dot(offset, offset);
  float feather = 1.;
  if (cinematic) {
    // Give the bright cores a wider footprint and fade the tails before
    // the noise cell changes. This makes moving stars hold their shape.
    falloff *= .70;
    feather = 1. - smoothstep(.027, .0529, distance2);
  }
  float peak = exp2(-falloff * distance2) * feather;
  vec3 hue = mix(vec3(1., .81, .65), vec3(.64, .80, 1.), seed.y);
  float energy = seed.w * seed.w;
  return hue * peak * (.13 + 1.25 * energy * energy);
}

vec3 worldNoise(vec3 q) {
  return textureLod(skyNoise, q / float(${NOISE_SIDE}), 0.).rgb * 2. - 1.;
}

float skyCloud(vec3 q) {
  return textureLod(skyNoise, q / float(${NOISE_SIDE}), 0.).r;
}

vec3 starField(vec3 ray, bool cinematic) {
  vec3 stars = starLayer(ray, 80., 90., cinematic)
             + .72 * starLayer(ray, 187., 57., cinematic);
  // A ragged dust lane through the centre of two much softer stellar bands.
  float latitude = dot(ray, vec3(-.54, .69, -.482));
  float bend = skyCloud(ray * 10.) - .5;
  float plane = abs(latitude + .065 * bend);
  float cloud = .48 * skyCloud(ray * 22.) + .32 * skyCloud(ray * 55.)
              + .20 * skyCloud(ray * 147.);
  float lane = smoothstep(.001, .052, abs(plane + .08 * (cloud - .55)));
  float haze = exp2(-plane * plane * 43.) * (.26 + cloud)
             + exp2(-plane * plane * 225.) * lane * cloud * 1.9;
  return stars * (.55 + .72 * haze) + haze * mix(vec3(.045, .068, .105),
                                               vec3(.11, .089, .082), cloud);
}

vec3 limbLight(float incidence) {
  float day = smoothstep(-.33, .62, incidence);
  float dusk = 1. - smoothstep(.0, .21, abs(incidence + .015));
  return mix(vec3(.024, .068, .145), vec3(.23, .60, 1.), day)
         + vec3(.53, .22, .04) * dusk;
}

vec2 projectedSun(vec3 sun) {
  return (terrainView ? terrainDistance : SKY_FOCAL_LENGTH) * sun.xy / max(.1, -sun.z);
}

float sunFacing(vec3 sun) {
  return 1. - smoothstep(-.35, -.10, sun.z);
}

float sunVisibility(vec2 center, vec3 sunDir) {
  if (!terrainView) return smoothstep(1. - SUN_DISK_EDGE, 1. + SUN_DISK_EDGE, length(center));
  vec2 uv = center / viewportScale * .5 + .5;
  if (all(greaterThanEqual(uv, vec2(0.))) && all(lessThanEqual(uv, vec2(1.)))) {
    // Sample across the disk so a ridge covers only its share of the
    // glare and exposure. The pattern is rotated to stagger horizon crossings.
    vec2 radius = .5 * SUN_DISK_EDGE * terrainDistance / (SKY_FOCAL_LENGTH * viewportScale);
    vec2 a = radius * vec2(.64, .25);
    vec2 b = radius * vec2(-.25, .64);
    float visible = step(1., textureLod(terrainDepth, uv, 0.).r);
    visible += step(1., textureLod(terrainDepth, uv + a, 0.).r);
    visible += step(1., textureLod(terrainDepth, uv - a, 0.).r);
    visible += step(1., textureLod(terrainDepth, uv + b, 0.).r);
    visible += step(1., textureLod(terrainDepth, uv - b, 0.).r);
    visible += step(1., textureLod(terrainDepth, uv + .82 * (a + b), 0.).r);
    visible += step(1., textureLod(terrainDepth, uv - .82 * (a + b), 0.).r);
    visible += step(1., textureLod(terrainDepth, uv + .82 * (a - b), 0.).r);
    visible += step(1., textureLod(terrainDepth, uv - .82 * (a - b), 0.).r);
    return visible / 9.;
  }
  float tangent = length(terrainEye + sunDir * max(0., -dot(terrainEye, sunDir)));
  return smoothstep(.995, 1.005, tangent);
}

vec3 spaceColor(vec2 p, vec3 sunDir, bool cinematic) {
  float radius = length(p);
  vec3 sun = transpose(terrainView ? terrainAxes : camera) * sunDir;
  vec3 sky = vec3(17., 24., 32.) / 255.;
  if (starsEnabled) {
    // A virtual sky camera gives the orthographic globe a finite angular radius.
    // The disk is clipped by the globe's coverage; only its exposed part blooms.
    vec3 ray = terrainView ? normalize(terrainRay(p)) : camera * normalize(vec3(p, -SKY_FOCAL_LENGTH));
    // Measure in the image plane to keep the solar disk circular off-axis.
    vec2 center = projectedSun(sun);
    float separation = length(p - center) * (terrainView ? SKY_FOCAL_LENGTH / terrainDistance : 1.);
    float facing = sunFacing(sun);
    float visible = terrainView ? sunVisibility(center, sunDir) : smoothstep(.96, 1.04, length(center));
    float glare = facing * visible / (1. + 12. * separation * separation);
    float disk = facing * (1. - smoothstep(.036, SUN_DISK_EDGE, separation));
    sky = vec3(.010, .019, .038);
    if (skyNoiseReady) {
      float stars = 1. - glare;
      if (terrainView) {
        stars *= 1. - .96 * smoothstep(4., 18., globeZoom)
          * smoothstep(-.21, .22, dot(normalize(terrainEye), sunDir));
      }
      // Rays are Earth-relative. Undo the change in sub-camera longitude
      // for distant stars only, leaving ground, cloud and auroral coordinates intact.
      vec2 turn = celestialRotation;
      ray.xz = mat2(turn.x,-turn.y,turn.y,turn.x) * ray.xz;
      sky += starField(ray, cinematic || terrainView) * stars;
    }
    sky += vec3(1., .70, .39) * glare * (.38 + 1.9 * exp2(-separation * 23.))
         + vec3(1., .99, .88) * disk;
  }
  if (terrainView) {
    vec3 ray = normalize(terrainRay(p));
    vec3 tangent = terrainEye - ray * min(0., dot(terrainEye, ray));
    float altitude = max(0., length(tangent) - 1.);
    float sunlight = dot(normalize(tangent), sunDir);
    float haze = .57 * exp2(-altitude * 94.) + .23 * exp2(-altitude * 32.);
    float daylight = smoothstep(-.2, .45, sunlight);
    float closeUp = smoothstep(4., 18., globeZoom);
    vec3 air = mix(limbLight(sunlight), vec3(.58, .76, .92), daylight * closeUp * .56);
    // At sunset the illuminated part of the horizon warms first. Keep
    // the sky opposite the sun in twilight and the high sky transparent.
    float towardSun = smoothstep(.44,.992,dot(ray,sunDir));
    float sunHeight = dot(normalize(terrainEye),sunDir);
    float sunset = (1. - smoothstep(.095,.48,abs(sunHeight))) * closeUp * towardSun;
    air = mix(air, vec3(1.,.48,.23), .76 * sunset);
    return sky + air * haze + vec3(.32,.095,.04) * sunset * exp2(-altitude * 29.);
  }
  float altitude = max(0., radius - 1.);
  float halo = .76 * exp2(-altitude * 104.) + .20 * exp2(-altitude * 25.);
  return sky + limbLight(dot(sun.xy, p) / max(radius, .001)) * halo;
}

vec3 spaceColor(vec2 p, vec3 sunDir) {
  return spaceColor(p, sunDir, false);
}

float lensRing(vec2 offset, float radius, float width) {
  float x = (length(offset) - radius) / width;
  return exp2(-x * x);
}

vec3 cinemaOptics(vec3 rgb, vec2 p, vec3 sunDir, float exposure, float flare) {
  vec2 screenPosition = p / viewportScale;
  float vignette = 1. - .12 * smoothstep(.30, 1.90, dot(screenPosition, screenPosition));
  float autoExposure = 1.;
  if (starsEnabled) {
    vec3 sun = transpose(terrainView ? terrainAxes : camera) * sunDir;
    vec2 center = projectedSun(sun);
    // Lens ghosts and exposure follow the visible fraction of the disk.
    // The full disk has to clear the limb before they reach full strength.
    float unoccluded = sunVisibility(center, sunDir);
    vec2 offscreen = max(vec2(0.), abs(center) / viewportScale - 1.);
    float inFrame = 1. - smoothstep(.0, .22, length(offscreen));
    float source = sunFacing(sun) * unoccluded * inFrame;
    autoExposure -= .23 * source;
    if (source * flare > .0001) {
      // Work in screen-height units so zoom changes the source position
      // without scaling the optics or distorting them on narrow displays.
      float screenScale = 1. / min(viewportScale.x, viewportScale.y);
      vec2 uv = p * screenScale;
      vec2 lamp = center * screenScale;
      vec2 offset = uv - lamp;
      float bloom = exp2(-13. * dot(offset, offset));
      float ring = lensRing(offset, .20, .056);
      vec2 ghostOffset = uv + .56 * lamp;
      float ghost = exp2(-210. * dot(ghostOffset, ghostOffset));
      float ghostRing = lensRing(uv + .26 * lamp, .11, .013);
      vec3 reflection = vec3(.29, .14, .046) * (.9 * bloom + .28 * ring)
                      + vec3(.025, .11, .095) * (.87 * ghost + .21 * ghostRing);
      rgb += reflection * (source * flare);
    }
  }
  vec3 mapped = max(vec3(0.), rgb) * (exposure * autoExposure * vignette);
  // Smoothly roll off highlights in the renderer's display colour space.
  // A shared gain keeps bright city lights and the solar disk from changing hue.
  float peak = max(mapped.r, max(mapped.g, mapped.b));
  float shoulder = max(0., peak - .72);
  return mapped * (1. - shoulder * shoulder / ((.28 + shoulder) * max(peak, .0001)));
}

vec3 terrainAtmosphere(vec3 rgb, vec3 point, vec3 eyeDir, float range, vec3 sunDir) {
  float incidence = dot(point, sunDir);
  float grazing = 1. - max(0., dot(point, eyeDir));
  float farHaze = smoothstep(.72, 2.5, range);
  float haze = grazing * grazing * (.075 + .72 * farHaze);
  vec3 air = mix(limbLight(incidence), vec3(.59, .73, .88),
    .65 * smoothstep(4., 18., globeZoom) * smoothstep(-.2, .45, incidence));
  float scatter = pow(max(0., -dot(eyeDir, sunDir)), 12.);
  float twilight = 1. - smoothstep(.02,.35,abs(incidence));
  air = mix(air,vec3(1.,.54,.32),.64 * twilight * scatter);
  return mix(rgb, air * .82 + vec3(.28, .15, .06) * scatter, haze);
}

vec3 atmosphere(vec3 rgb, vec2 p, vec3 point, vec3 sunDir) {
  float grazing = 1. - sqrt(max(0., 1. - dot(p, p)));
  float haze = grazing * grazing * grazing;
  vec3 light = limbLight(dot(point, sunDir));
  return rgb * (1. - .38 * haze) + light * (.46 * haze + .35 * haze * haze * haze);
}
`;

function skySamples() {
  const samples = new Uint8Array(NOISE_SIDE ** 3 * 4);
  let seed = 0x82630a27;
  for (let index = 0; index < samples.length; index++) {
    seed ^= seed << 13;
    seed ^= seed >>> 17;
    seed ^= seed << 5;
    samples[index] = seed >>> 24;
  }
  return samples;
}

export function createGlobeSky(gl, program) {
  const previous = gl.getParameter(gl.CURRENT_PROGRAM);
  const active = gl.getParameter(gl.ACTIVE_TEXTURE);
  const premultiply = gl.getParameter(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL);
  const flip = gl.getParameter(gl.UNPACK_FLIP_Y_WEBGL);
  let texture = gl.createTexture();
  function dispose() {
    if (texture) gl.deleteTexture(texture);
    texture = null;
  }
  try {
    gl.useProgram(program);
    gl.uniform1i(gl.getUniformLocation(program, "skyNoise"), SKY_UNIT);
    if (texture) {
      gl.activeTexture(gl.TEXTURE0 + SKY_UNIT);
      gl.bindTexture(gl.TEXTURE_3D, texture);
      gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
      gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
      gl.texParameteri(gl.TEXTURE_3D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
      gl.texImage3D(gl.TEXTURE_3D, 0, gl.RGBA8, NOISE_SIDE, NOISE_SIDE, NOISE_SIDE,
        0, gl.RGBA, gl.UNSIGNED_BYTE, skySamples());
      if (gl.getError() !== gl.NO_ERROR) dispose();
    }
    gl.uniform1i(gl.getUniformLocation(program, "skyNoiseReady"), texture ? 1 : 0);
  } finally {
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, premultiply);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, flip);
    gl.activeTexture(active);
    gl.useProgram(previous);
  }
  return { get bytes() { return texture ? NOISE_SIDE ** 3 * 4 : 0; }, dispose };
}
