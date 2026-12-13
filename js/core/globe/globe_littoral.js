// The same two filtered shore footprints describe water sheltered by
// surrounding land and land exposed to adjacent water.
export const LITTORAL_SHADER = `
vec4 bankCoverage(vec3 point, vec2 uv, Shore coast) {
  vec2 bank = vec2(0.);
  if (!terrainView || globeZoom <= 3.) return vec4(0.);
  if (surfaceMaskReady && coast.weight < 1.) {
    bank.y = textureLod(surfaceLandMap,uv,1.85).r;
    bank.x = bank.y;
    if (bank.y > .001 && bank.y < .999) bank.x = textureLod(surfaceLandMap,uv,.65).r;
  }
  if (localShore && fineStrength > 0.) {
    vec3 local = transpose(fineCamera) * point;
    vec2 offset = local.xy * fineScale * vec2(1.,-1.);
    float fade = smoothstep(.0,.045,.5 - max(abs(offset.x),abs(offset.y))) * fineStrength;
    if (fade > 0. && local.z > .24) {
      vec2 q = .5 + offset;
      float wide = textureLod(selectedMap,q,4.8).r;
      float narrow = wide;
      if (wide > .001 && wide < .999) narrow = textureLod(selectedMap,q,2.4).r;
      bank = mix(bank,vec2(narrow,wide),fade);
    }
  }
  if (coast.weight > 0.) {
    vec2 q = (uv - shoreRect.xy) / shoreRect.zw;
    bank = mix(bank,vec2(coast.banks, textureLod(selectedMap,q,5.3).r),coast.weight);
  }
  vec2 wet = smoothstep(vec2(.012,.025), vec2(.54,.61), bank);
  vec2 dry = smoothstep(vec2(.015,.025), vec2(.65,.56), 1. - bank);
  return vec4(wet,dry) * smoothstep(3.,12.,globeZoom);
}

vec3 waterPigment(vec3 base, vec3 p, vec2 bank, float lake, float pixelRadius, float seaDepth) {
  float close = smoothstep(3.,14.,globeZoom);
  if (close <= 0.) return base;
  // Mapped bathymetry limits the marine shelf at steep coasts. Use the
  // shoreline footprint when the scene has no depth for this pixel.
  float shallows = clamp(.79 * bank.y + .24 * bank.x,0.,1.);
  float marineShelf = shallows;
  if (seaDepth >= 0.) {
    float shelfDepth = 1. - smoothstep(26.,172.,seaDepth);
    marineShelf = shelfDepth * (.64 + .36 * shallows);
  }
  if (lake <= .001 && marineShelf <= .001) return base;
  float silt = .5;
  if (skyNoiseReady) {
    vec3 basin = worldNoise(p * 143.);
    float level = 1. - smoothstep(.0002,.0013,pixelRadius);
    silt += .29 * basin.g + .18 * level * worldNoise(p * 849. + basin * 1.8).b;
  }
  float cold = smoothstep(.32,.81,abs(p.y));
  vec3 clear = mix(vec3(.106,.438,.442),vec3(.104,.335,.416),cold);
  vec3 sea = mix(base,clear,marineShelf * close * (.19 + .16 * silt) * (1. - lake));
  vec3 deep = mix(vec3(.052,.230,.255),vec3(.053,.162,.267),cold);
  vec3 siltbed = mix(vec3(.272,.402,.296),vec3(.128,.350,.411),cold);
  vec3 pool = mix(deep,siltbed,shallows * (.66 + .46 * silt));
  pool *= .89 + .20 * silt;
  // Lake colours stay tied to their own shore distance, even where the
  // marine raster has zero or stale values underneath a scenario's lake.
  return mix(sea,pool,.58 * lake * close);
}

vec3 wetShore(vec3 base, vec3 point, vec2 uv, vec2 dx, vec2 dy, float pixelRadius,
              float altitude, vec2 shore, float surveyed, float land) {
  if (shore.y < .004 || landBlend <= 0.) return base;
  vec4 atlas = terrainReady ? textureGrad(terrainNormals,uv,dx,dy) : vec4(.502,.502,.46,.502);
  float slope = length((atlas.rg * 255. - 128.) / 124.);
  float dry = landMaterialReady ? atlas.b : .46;
  float wetland = landMaterialReady ? clamp((128. - atlas.a * 255.) / 112.,0.,1.) : 0.;
  float low = 1. - smoothstep(20.,175.,altitude);
  float gentle = 1. - smoothstep(.13,.62,slope);
  // Only gently sloping low land develops broad damp sediment. Steep
  // shores retain their rocks and higher lake shores retain a narrow rim.
  float flats = shore.y * gentle * low * mix(.35,.88,wetland);
  float exposed = shore.x * mix(.48,1.,gentle) * mix(.70,1.,surveyed);
  float textureWeight = 1. - smoothstep(.00020,.0015,pixelRadius);
  float grain = 0.;
  if (skyNoiseReady && textureWeight > .002) {
    vec3 soil = worldNoise(point * 603.);
    grain = (.67 * soil.r + .33 * soil.b) * textureWeight;
  }
  float saturated = smoothstep(.09,.86,exposed + flats + .29 * grain * max(exposed,flats));
  vec3 sediment = mix(vec3(.36,.29,.19),vec3(.51,.408,.27),smoothstep(.35,.91,dry));
  vec3 moss = vec3(.176,.265,.145);
  float growth = vegetation ? wetland * gentle * (.59 + .29 * grain) * (1. - .44 * exposed) : 0.;
  vec3 damp = mix(sediment,moss,growth);
  damp = mix(base * vec3(.73,.78,.74),damp,.44 * gentle);
  damp *= .96 + .14 * grain;
  float ink = smoothstep(.063,.22,dot(base,vec3(.24,.66,.10)));
  return mix(base,damp,min(.52,saturated * (.32 + .28 * wetland)) * land * landBlend * ink);
}
`;
