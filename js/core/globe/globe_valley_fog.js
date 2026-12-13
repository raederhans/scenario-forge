// Integrate a shallow inversion layer between the depth hit and the eye.
// The local height pyramid supplies both the valley floor and its surroundings.
export const VALLEY_FOG_SHADER = `
vec3 valleyMist(vec3 rgb, vec3 point, vec3 eyeDir, float range, vec2 uv) {
  if (highlandRect.z <= 0. || !surfaceMaskReady) return rgb;
  vec2 local = patchUV(uv, highlandRect);
  float margin = .5 - max(abs(local.x - .5), abs(local.y - .5));
  float fade = smoothstep(.025, .13, margin) * smoothstep(8., 18., globeZoom)
             * (1. - smoothstep(.955, .99, abs(point.y)));
  if (fade <= 0.) return rgb;
  float basinLevel = compactEffects ? 3.35 : 4.35;
  // The coarser footprint includes adjacent ridges. Skip open water and
  // low plains before reconstructing the ray and sampling the column.
  float region = textureLod(highlands, local, basinLevel + 2.).r;
  if (region <= 0.) return rgb;
  fade *= smoothstep(0., .006, region);

  // Depth stores axial distance in units of the camera's focus distance.
  // Recover the displaced surface radius so ridges occlude even grazing rays.
  float distanceToEye = range * terrainDistance / max(.001, dot(terrainAxes[2], eyeDir));
  float radius = dot(point, terrainEye - distanceToEye * eyeDir);
  float mu = dot(point, eyeDir);
  float span = min(distanceToEye, min(.009, .24 * heightScale / max(.18, mu)));
  // Limit the march to 57 km. A tangent basis suffices for the UV offsets
  // over this short segment. Keep spherical curvature in the vertical term.
  float parallel = length(point.xz);
  vec3 east = vec3(point.z, 0., -point.x) / parallel;
  vec2 slope = vec2(dot(east, eyeDir) / parallel, -2. * dot(cross(point, east), eyeDir))
             / (2. * PI * highlandRect.zw);
  float count = compactEffects ? 3. : 6.;
  float column = 0.;
  float start = 0.;
  for (int i = 0; i < 6; ++i) {
    if (float(i) >= count) break;
    // Shorter segments near the depth hit resolve narrow gullies without
    // screen-space dithering, which would shimmer during an orbit.
    float u = (float(i) + 1.) / count;
    float end = span * u * u;
    float t = .5 * (start + end);
    float alt = (radius - 1. + t * (mu + .5 * t * (1. - mu * mu))) / heightScale;
    vec2 q = local + t * slope;
    float basin = textureLod(highlands, q, basinLevel).r;
    float ground = textureLod(highlands, q, .45).r;
    float pocket = smoothstep(-.012, .090, basin - ground) * smoothstep(.005, .065, basin);
    float above = alt - ground;
    if (pocket > 0. && above > -.025 && alt < basin + .105) {
      vec3 pos = point * radius + t * eyeDir;
      float noise = skyNoiseReady ? skyCloud(pos * 535. + vec3(.018, 0., .006) * cloudSeconds) : .5;
      float ceiling = basin + .085 * (noise - .45);
      float layer = smoothstep(-.025, .012, above) * (1. - smoothstep(-.043, .058, alt - ceiling));
      column += (end - start) * pocket * layer * (.58 + .84 * noise) * exp2(-6. * max(above, 0.));
    }
    start = end;
  }
  if (column <= 0.) return rgb;
  float incidence = dot(point, sunDirection);
  float day = smoothstep(-.15, .28, incidence);
  float dusk = 1. - smoothstep(.01, .28, abs(incidence));
  float forward = pow(max(0., -dot(eyeDir, sunDirection)), 6.);
  vec3 mist = mix(vec3(.07, .105, .165), vec3(.78, .86, .94), day);
  mist += dusk * vec3(.28, .114, .015) * (.52 + forward);
  float depth = valleyFog * column / heightScale * (4.8 + 3.2 * dusk);
  return mix(rgb, mist, fade * (.54 + .14 * day) * (1. - exp2(-depth)));
}
`;
