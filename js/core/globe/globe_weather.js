// R stores low cloud cover, G stores the independent upper-level streamers.
const STANDARD = new URL("../../../vendor/textures/globe/clouds-2048.webp", import.meta.url);
const COMPACT = new URL("../../../vendor/textures/globe/clouds-1024.webp", import.meta.url);
const VORTEX = new URL("../../../vendor/textures/globe/cloud-vortex.webp", import.meta.url);

export const WEATHER_SHADER = `
uniform sampler2D cloudBands, cloudVortex;
uniform bool cloudBandsReady, cloudVortexReady, compactClouds;

// Intersect a ray from the surface with a concentric shell. Unlike a tangent
// plane approximation this remains bounded all the way to the horizon.
vec3 cloudShell(vec3 p, vec3 direction, float height) {
  float mu = max(0., dot(p, direction));
  float distanceToShell = sqrt(mu * mu + height * (2. + height)) - mu;
  return (p + direction * distanceToShell) / (1. + height);
}

vec2 cloudCoordinates(vec3 p) {
  float lon = dot(p.xz, p.xz) < 1e-12 ? 0. : atan(p.x, p.z);
  return vec2(.5 + lon / (2. * PI), .5 - asin(clamp(p.y, -1., 1.)) / PI);
}

vec2 cloudStorm(vec3 p, float seconds, float lod, float background) {
  vec4 cell = weatherCells[0];
  float spin = .061, phase = -3.1;
  if (dot(p, cell.xyz) < .973) {
    cell = weatherCells[1];
    spin = .084;
    phase = 3.04;
  }
  if (dot(p, cell.xyz) < .973) {
    cell = weatherCells[2];
    spin = .093;
    phase = 4.44;
  }
  if (dot(p, cell.xyz) < .973 || cell.w <= .001) return vec2(background, 0.);
  vec3 center = cell.xyz;
  vec3 east = normalize(vec3(center.z, 0., -center.x));
  vec3 north = cross(center, east);
  float size = mix(.60, 1.06, cell.w) * (.185 + .021 * center.z);
  vec2 d = vec2(dot(p, east), -dot(p, north) * sign(center.y)) / size;
  float radius = length(d);
  if (radius >= 1.) return vec2(background, 0.);
  // In this tangent frame the same texture spins in opposite directions
  // in the two hemispheres. Slower outer bands unwind as the core rotates.
  float angle = seconds * spin + phase + .56 * radius * sin(seconds * .081 + phase);
  float c = cos(angle), s = sin(angle);
  vec2 coord = .5 + .5 * mat2(c, s, -s, c) * d;
  float storm = textureLod(cloudVortex, coord, lod).r * cell.w;
  float eye = (1. - smoothstep(.065, .22, radius)) * cell.w;
  float lower = background * (1. - .90 * eye);
  return vec2(lower + (1. - lower) * storm, storm);
}

vec2 advectedCloudUV(vec3 p, float seconds, bool upper) {
  vec2 uv = cloudCoordinates(p);
  float latitude = abs(p.y);
  float westerlies = smoothstep(.24, .55, latitude) * (1. - smoothstep(.86, .99, latitude));
  float speed = upper ? .00024 : .00012;
  float shearRate = upper ? .017 : .014;
  float shearLimit = upper ? .026 : .018;
  float phase = 7. * p.y + (upper ? 1.08 : 0.);
  // Bound the shear across latitudes so the front bends but never stretches
  // into ever thinner bands over long playback. The central drift keeps
  // moving through the independent oscillations in the two layers.
  float shear = shearLimit * (2. * westerlies - 1.) * sin(seconds * shearRate);
  uv.x -= speed * seconds + shear + (.004 + .006 * westerlies) * sin(seconds * .031 + phase);
  uv.y += .0029 * sin(seconds * (upper ? .043 : .037) + phase) * (1. - latitude);
  return uv;
}

// Look back into the same moving lower deck as the view ray. Integrate
// over a wider cone at grazing angles rather than reflecting sharp texels.
float reflectedCloud(vec3 point, vec3 mirror, float pixelRadius) {
  if (!cloudBandsReady) return 0.;
  float elevation = max(0., dot(point,mirror));
  vec3 base = cloudShell(point,mirror,.0038);
  vec2 uv = advectedCloudUV(base,cloudSeconds,false);
  float footprint = max(.00048,pixelRadius) / (.46 + elevation);
  float lod = log2(float(textureSize(cloudBands,0).x) * footprint);
  float mass = textureLod(cloudBands,uv,lod).r;
  return cloudDensity * mass * smoothstep(.0,.13,elevation);
}

struct CloudSample {
  float low;
  float high;
  float rain;
  float edgeLight;
};

CloudSample weatherField(vec3 p, vec3 direction, float seconds, bool storms, float lod, bool shadow, vec3 sunDir) {
  bool economy = compactClouds || compactEffects;
  vec3 low = cloudShell(p, direction, .0038);
  vec2 uv = advectedCloudUV(low, seconds, false);
  float lower = textureLod(cloudBands, uv, lod).r;
  vec2 moist = vec2(lower, 0.);
  if (storms && cloudVortexReady) {
    moist = cloudStorm(low, seconds, lod + (economy ? 2.45 : 1.20), lower);
  }
  if (shadow && economy) return CloudSample(moist.x, 0., moist.y, 0.);
  vec2 upperUV = advectedCloudUV(cloudShell(p, direction, .007), seconds, true);
  float upper = textureLod(cloudBands, upperUV, lod).g;
  float edgeLight = 0.;
  if (!shadow && !economy && lower > .055 && dot(p, sunDir) > -.20) {
    // The second tap faces the sun and is filtered at the same cloud scale.
    // The slope exposes bright sides and keeps valleys between clouds in shade.
    float parallel = length(low.xz);
    vec3 east = vec3(low.z, 0., -low.x) / max(.08, parallel);
    vec2 tilt = vec2(dot(sunDir, east) / max(.26, parallel), -2. * dot(sunDir, cross(low, east)));
    float towardSun = textureLod(cloudBands, uv + tilt * .0027, lod).r;
    edgeLight = clamp((lower - towardSun) * 2.7, -.66, .77) * (1. - .65 * moist.y);
  }
  return CloudSample(moist.x, upper, moist.y, edgeLight);
}

float cloudCover(CloudSample clouds) {
  return clouds.low + .49 * clouds.high * (1. - clouds.low);
}

// Integrate upward light over a wider footprint than the direct city cores.
// The cloud drifts through the light field while its sources stay on the ground.
vec3 illuminatedClouds(vec3 point, vec3 eyeDir, float range, float cloud, float lod) {
  float close = smoothstep(3., 14., globeZoom);
  float baseHeight = mix(.0038, .00087, close);
  float height = 0.;
  if (terrainView) {
    float distanceToEye = range * terrainDistance / max(.001, dot(terrainAxes[2], eyeDir));
    height = max(0., length(terrainEye - distanceToEye * eyeDir) - 1.);
    if (height >= baseHeight) return vec3(0.);
  }
  vec3 base = cloudShell(point, eyeDir, baseHeight - height);
  vec2 uv = cloudCoordinates(base);
  float radius = max(.00052, exp2(lod) / float(textureSize(cloudBands, 0).x));
  vec2 width = vec2(radius / max(.25, length(base.xz)), 0.);
  vec2 depth = vec2(0., radius * 2.);
  vec3 flux = cityEmission(uv, width, depth);
  if (!compactEffects) flux = mix(flux, cityEmission(uv, width * 3.4, depth * 3.4), .42);
  if (flux.r < .001) return vec3(0.);

  // At terrain scale resolve a broken low deck below the global cloud bands.
  // Advection and the small-scale wisps use the same paused clock as the sky.
  float cover = cloud;
  if (skyNoiseReady && close > 0.) {
    vec3 air = base * 137. - cloudSeconds * .025 * prevailingWind(base);
    vec3 mass = worldNoise(air);
    float vapor = mass.r + .63 * worldNoise(air.yzx * 3.78 + mass * 1.08).g;
    if (!compactEffects) vapor += .38 * worldNoise(air.zxy * 13.1 + mass * 2.6).b;
    float wisps = smoothstep(-.39, .43, vapor + .38 * cloud);
    cover = mix(cloud, .25 * cloud + .75 * wisps, close);
  }
  float slant = 1. - clamp(dot(point, eyeDir), 0., 1.);
  float scattering = cover * cloudDensity * cloudBounce * (.52 + .52 * slant);
  scattering *= 1. - smoothstep(.45, 1., height / baseHeight);
  return flux * vec3(1., .83, .73) * (lightBrightness * scattering / (1. + flux.r * .6));
}

vec3 weatherSurface(vec3 rgb, vec3 point, vec3 sunDir, vec3 eyeDir,
                    float seconds, float density, bool storms, float zoom, float range, float land) {
  if (!cloudBandsReady || density <= 0.) return rgb;
  float view = max(.12, dot(point, eyeDir));
  float cosine = dot(point, sunDir);
  float day = smoothstep(-.185, .12, cosine);
  float lod = log2(float(textureSize(cloudBands, 0).x) / (1950. * zoom * view));
  CloudSample front = weatherField(point, eyeDir, seconds, storms, lod, false, sunDir);
  float cloud = cloudCover(front);
  float shade = cosine > 0. ? cloudCover(weatherField(point, sunDir, seconds, storms, lod + .85, true, sunDir)) : 0.;
  float strength = density * (1. - .42 * smoothstep(2., 9., zoom));
  // Cloud shadow and foreground opacity both reduce political contrast.
  // Retain colour under daytime clouds, tapering out for dense overcast
  // and natural terrain. Seas and the twilight band keep their lighting.
  float political = land * (1. - landBlend) * smoothstep(.14, .28, cosine)
                  * (1. - smoothstep(.65, 1., cloudDensity));
  rgb *= 1. - mix(.40, .18, political) * strength * shade * smoothstep(0., .20, cosine);
  float rain = smoothstep(.27, .70, front.rain);
  if (rain > 0.) {
    // Dense storm bands leave a translucent veil below them, strongest when
    // seen across the slanted column. Keep the rain out of the clear eye.
    float slant = 1. - view;
    float veil = rain * (.27 + .48 * slant);
    if (!compactClouds && !compactEffects && skyNoiseReady && zoom > 1.6) {
      vec3 air = cloudShell(point, eyeDir, .00085);
      vec3 flow = prevailingWind(air);
      vec3 across = cross(air, flow);
      float curtains = skyCloud(vec3(dot(air, vec3(.383, .838, -.389)) * 189.,
        dot(point, across) * 61., dot(point, flow) * 210. - seconds * .045));
      veil *= mix(1., .43 + 1.07 * curtains, smoothstep(1.6, 4.5, zoom) * smoothstep(.30, .85, slant));
    }
    vec3 mist = mix(vec3(.09, .13, .20), vec3(.41, .48, .55), day);
    rgb = mix(rgb, mist, veil * strength * mix(.72, .40, political));
  }
  vec3 lowerLight = mix(vec3(.61, .68, .77), vec3(1., .995, .975),
    clamp(.43 + .36 * max(cosine, 0.) + .20 * front.low + .50 * front.edgeLight - .16 * rain, 0., 1.));
  float highIllumination = smoothstep(-.26, .38, cosine)
    + .22 * (1. - smoothstep(.13, .38, abs(cosine))) * smoothstep(-.20, .01, cosine);
  vec3 upperLight = mix(vec3(.69, .77, .87), vec3(.96, .981, 1.), min(1., highIllumination));
  float wisps = .49 * front.high * (1. - front.low) / max(.001, cloud);
  vec3 lit = mix(lowerLight, upperLight, wisps);
  float dusk = 1. - smoothstep(.0, .27, abs(cosine));
  lit *= mix(vec3(1.), vec3(1.12, .75, .54), dusk);
  vec3 tint = mix(vec3(.19, .25, .36), lit, day);
  float opacity = 1. - exp2(-strength * (1.88 * front.low + .84 * front.high) * mix(.48, 1., day));
  rgb = mix(rgb, tint, opacity * mix(1., .67, political));
  if (front.rain > .12 && day < 1. && skyNoiseReady && !compactClouds) {
    // A slow bloom of light inside one rain band. No screen-wide flash,
    // independent timer or change of exposure on the night side.
    vec3 cell = worldNoise(point * 42. + seconds * vec3(.036,.018,-.027));
    float phase = .56 * seconds + 9. * point.z + 3. * point.x + cell.y;
    float pulse = smoothstep(.82,1.,sin(phase)) * smoothstep(.27,.73,cell.r);
    rgb += vec3(.47,.59,.88) * (pulse * (1. - day) * rain * strength);
  }
  if (cloudBounce > 0. && day < 1. && nightLights && lightBrightness > 0.
      && surfaceLightStrength > 0. && surfaceMaskReady) {
    vec3 scatter = illuminatedClouds(point, eyeDir, range, cloud, lod);
    rgb += (1. - day) * scatter * (1. - min(rgb, vec3(1.)));
  }
  return rgb;
}
`;

export function createGlobeWeather(gl, program, onChange, forceCompact = false) {
  const controller = new AbortController();
  const { signal } = controller;
  const maxSize = gl.getParameter(gl.MAX_TEXTURE_SIZE);
  const compact = forceCompact || maxSize < 2048 || globalThis.navigator?.deviceMemory <= 4;
  const textures = new Map();
  let bytes = 0;

  function setUniform(name, value) {
    gl.uniform1i(gl.getUniformLocation(program, name), value);
  }

  function upload(bitmap, name, unit, bands) {
    const active = gl.getParameter(gl.ACTIVE_TEXTURE);
    const previous = gl.getParameter(gl.CURRENT_PROGRAM);
    const texture = gl.createTexture();
    if (!texture) return;
    try {
      gl.activeTexture(gl.TEXTURE0 + unit);
      gl.bindTexture(gl.TEXTURE_2D, texture);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, bands ? gl.REPEAT : gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
      gl.texImage2D(gl.TEXTURE_2D, 0, bands ? gl.RG8 : gl.R8, bands ? gl.RG : gl.RED, gl.UNSIGNED_BYTE, bitmap);
      gl.generateMipmap(gl.TEXTURE_2D);
      if (gl.getError() !== gl.NO_ERROR) return;
      gl.useProgram(program);
      setUniform(name, unit);
      setUniform(name + "Ready", 1);
      if (bands) setUniform("compactClouds", Number(bitmap.width === 1024));
      textures.set(name, texture);
      bytes += Math.ceil(bitmap.width * bitmap.height * (bands ? 2 : 1) * 4 / 3);
    } finally {
      if (!textures.has(name)) gl.deleteTexture(texture);
      gl.activeTexture(active);
      gl.useProgram(previous);
    }
  }

  async function load(name, unit, candidates) {
    const bands = name === "cloudBands";
    for (const [url, width] of candidates) {
      if (signal.aborted || gl.isContextLost()) return;
      if (width > maxSize) continue;
      let bitmap;
      try {
        const response = await fetch(url, { signal });
        if (!response.ok) continue;
        bitmap = await createImageBitmap(await response.blob(), {
          colorSpaceConversion: "none", premultiplyAlpha: "none",
        });
        if (signal.aborted || gl.isContextLost()) return;
        if (bitmap.width === width && bitmap.height === (bands ? width / 2 : width)) {
          upload(bitmap, name, unit, bands);
        }
      } catch {
        // The surface remains usable if decoding or texture allocation fails.
      } finally {
        bitmap?.close();
      }
      if (textures.has(name)) {
        onChange();
        return;
      }
    }
  }
  const fallback = [COMPACT, 1024];
  load("cloudBands", 12, compact ? [fallback] : [[STANDARD, 2048], fallback]).then(() => {
    if (textures.has("cloudBands")) load("cloudVortex", 13, [[VORTEX, 384]]);
  });
  return {
    get bytes() { return bytes; },
    get ready() { return textures.has("cloudBands"); },
    dispose() {
      controller.abort();
      if (textures.size && !gl.isContextLost()) {
        const previous = gl.getParameter(gl.CURRENT_PROGRAM);
        gl.useProgram(program);
        for (const [name, texture] of textures) {
          setUniform(name + "Ready", 0);
          gl.deleteTexture(texture);
        }
        gl.useProgram(previous);
      }
      textures.clear();
      bytes = 0;
    },
  };
}
