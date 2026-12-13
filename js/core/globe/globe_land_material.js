// The relief atlas stores normal components in RG, dryness in B and signed
// wetland and mineral coverage in A. The coverages blend across mip levels.
export const LAND_MATERIAL_SHADER = `
uniform bool landMaterialReady;
uniform bool vegetation;

vec3 landMaterial(vec3 base, vec3 point, vec2 uv, vec2 dx, vec2 dy, float land, float altitude) {
  if (!terrainReady || !landMaterialReady) return base;
  vec4 atlas = textureGrad(terrainNormals, uv, dx * .82, dy * .82);
  float cover = atlas.a * 255. - 128.;
  float mineral = clamp(cover / 127., 0., 1.);
  float wetland = clamp(-cover / 112., 0., 1.);
  float latitude = abs(point.y);
  float steep = smoothstep(.24, .82, length((atlas.rg * 255. - 128.) / 124.));
  float treeline = mix(3800., 270., smoothstep(.36, .96, latitude));
  float alpine = smoothstep(treeline - 500., treeline + 600., altitude);
  float tundra = max(alpine, smoothstep(.85, .97, latitude));
  float tropical = (1. - smoothstep(.12, .51, latitude)) * (1. - .86 * alpine);
  float boreal = smoothstep(.55, .86, latitude + min(.16, altitude * .00006));
  float chill = -sign(point.y) * dot(seasonPhase, vec2(.98, -.20));
  float dormant = smoothstep(-.34, .70, chill) * smoothstep(.20, .67, latitude + .18 * alpine);

  // Measure the longest projected footprint, including oblique views.
  vec2 metric = vec2(2. * length(point.xz), 1.) * PI;
  float footprint = max(length(dx * metric), length(dy * metric));
  vec3 region = vec3(0.);
  if (skyNoiseReady && footprint < .0038) {
    region = worldNoise(point * 153. + vec3(2., 13., 5.)) * (1. - smoothstep(.0016, .0038, footprint));
  }
  float dry = clamp(atlas.b + .037 * region.r, 0., 1.);
  float forest = (1. - smoothstep(.29, .59, dry)) * (1. - .94 * tundra) * (1. - .49 * steep);
  float desert = smoothstep(.65, .94, dry) * (1. - .82 * tundra) * (1. - .96 * wetland);

  vec3 canopy = mix(vec3(.155, .296, .169), vec3(.106, .270, .150), tropical);
  canopy = mix(canopy, vec3(.151, .245, .218), boreal);
  canopy = mix(canopy, vec3(.269, .286, .166), .36 * dormant * (1. - boreal) * (1. - tropical));
  vec3 field = mix(vec3(.403, .482, .263), vec3(.623, .542, .335), smoothstep(.40, .80, dry));
  field = mix(field, vec3(.492, .424, .292), .56 * dormant);
  vec3 upland = mix(vec3(.316, .373, .257), vec3(.518, .426, .345), smoothstep(.37, .82, dry));
  upland = mix(upland, vec3(.497, .449, .341), .39 * dormant);
  field = mix(field, upland, tundra);
  vec3 sand = mix(vec3(.832, .657, .415), vec3(.706, .584, .434), smoothstep(.52, .77, latitude));
  vec3 damp = mix(vec3(.227, .344, .228), vec3(.442, .459, .289), smoothstep(.27, .68, dry));
  field = mix(field, damp, wetland * .79);

  // Filter each band of detail before it falls below a pixel. The broad
  // terrain colours still work when near scenery or expensive detail is off.
  float finish = 1. + .11 * region.g;
  if (terrainView && skyNoiseReady && footprint < .00090) {
    float close = smoothstep(9., 29., globeZoom);
    vec3 surfaceGrain = worldNoise(point * 648. + 1.37 * region + vec3(9., 4., 0.));
    surfaceGrain *= close * (1. - smoothstep(.00035, .00090, footprint));
    if (vegetation) {
      float gaps = smoothstep(.10, .72, surfaceGrain.r + .31 * region.b);
      forest *= 1. - mix(.20, .48, boreal) * gaps;
      canopy *= 1. + mix(.14, .24, tropical) * surfaceGrain.g;
      field *= 1. + .12 * surfaceGrain.b;
    }
    finish += .065 * surfaceGrain.r;
    if (!compactEffects && footprint < .00024) {
      float detail = close * (1. - smoothstep(.00006, .00024, footprint));
      if (vegetation && desert < .97) {
        // Broadleaf crowns grade into longer, darker stands in the taiga.
        vec3 trees = worldNoise(point * mix(6410., 4430., boreal) + 2.2 * surfaceGrain + vec3(11., 3., 18.));
        float clumps = mix(trees.g, .66 * trees.r + .34 * surfaceGrain.b, boreal);
        canopy *= 1. + detail * (.23 * clumps + .09 * trees.b);
        field *= 1. + detail * .11 * trees.r;
      }
      if (desert > .025 && steep < .90) {
        // Broad wind corridors, then narrower slip faces. Vary spacing
        // along the ridges so the sand sea breaks into staggered chains.
        vec3 wind = normalize(vec3(.82,.18,-.4) - point * dot(point,vec3(.82,.18,-.4)) + vec3(.0,.0001,.0));
        vec3 bed = worldNoise(point * 2040. + region * 1.9);
        float flow = dot(point, vec3(.82,.18,-.4));
        float phase = 15300. * flow + 11. * surfaceGrain.b + 3.4 * bed.r;
        float broken = smoothstep(-.28,.59,bed.g + .46 * surfaceGrain.r);
        phase += broken * (1.7 * bed.b + 1.2);
        float ridge = sin(phase) + .23 * sin(2. * phase + .55);
        float light = dot(wind, sunDirection) * ridge + .22 * bed.g;
        float chains = smoothstep(-.30,.32,region.r + .7 * surfaceGrain.g + .25 * bed.b);
        float fade = 1. - smoothstep(.000038,.000128,footprint);
        sand *= 1. + detail * (1. - steep) * (.094 * bed.b + fade * (.036 + .29 * chains) * light * (1. - .69 * broken));
      }
      if (footprint < .000071) {
        float fine = close * (1. - smoothstep(.000014, .000071, footprint));
        vec3 grain = worldNoise(point * 23400. + 4. * surfaceGrain + 9.7);
        float crowns = vegetation ? forest * (smoothstep(-.32,.4,grain.g + .28 * grain.r) - .48) : 0.;
        finish += fine * (.10 * grain.b + .31 * crowns);
      }
    }
  }
  vec3 soil = mix(mix(field, canopy, forest), sand, desert);
  vec3 stone = mix(vec3(.385, .385, .37), vec3(.60, .535, .447), dry);
  float exposed = smoothstep(.06, .54, mineral) * mix(1., .78, alpine * (1. - steep));
  vec3 material = mix(soil, stone, exposed) * finish;
  material = mix(material, vec3(.86, .905, .93), smoothstep(.53, .98, mineral + .025 * region.r));

  // Leave dark cartographic linework legible even at full material strength.
  float ink = smoothstep(.055, .225, dot(base, vec3(.24, .66, .10)));
  // A nearly black territory can cover an entire forest. Keep its tint
  // through landBlend without treating the whole country as dark linework.
  if (terrainView) ink = mix(.90, 1., ink);
  return mix(base, material, land * ink);
}
`;
