// Visual season model, not measured snow depth or observed ice extent.
// The weather field is anchored to the sphere. Changing the date moves
// the melt front through persistent banks, leads and fractures.
export const FROST_SHADER = `
uniform vec3 frostStrength;

float localWinter(vec3 p, vec2 lag) {
  return -sign(p.y) * dot(seasonPhase, lag);
}

// Warmer maritime winters around western Europe, colder continental
// interiors and an equatorward ice tongue in the Labrador Sea.
float continentalCold(vec3 p) {
  float atlantic = smoothstep(.88,.997,dot(p,vec3(-.076,.843,.532)));
  float labrador = smoothstep(.91,.998,dot(p,vec3(-.464,.843,.271)));
  float asia = smoothstep(.70,.985,dot(p,vec3(.54,.805,-.246)));
  return .045 * labrador + .049 * asia - .096 * atlantic;
}

float frostGrain(vec3 p, float pixel) {
  if (!skyNoiseReady) return 0.;
  vec3 weather = worldNoise(p * 18.);
  float grain = weather.r + .68 * worldNoise(p * 67. + weather * 1.7).g;
  if (!compactEffects && pixel < .0018) {
    float grains = worldNoise(p * 330. + weather).b;
    grain += .37 * grains * (1. - smoothstep(.0004,.0018,pixel));
  }
  return grain;
}

vec3 seasonalLand(vec3 base, vec3 p, vec2 uv, vec2 dx, vec2 dy, float pixel, float altitude, float land) {
  if (frostStrength.x <= 0.) return base;
  float latitude = abs(p.y);
  float winter = localWinter(p,vec2(.9848,-.17365));
  vec4 atlas = terrainReady ? textureGrad(terrainNormals,uv,dx,dy) : vec4(.502,.502,.42,.50);
  vec2 slope = (atlas.rg * 255. - 128.) / 124.;
  float rough = min(1.,length(slope));
  float dry = landMaterialReady ? atlas.b : .42;
  float mineral = landMaterialReady ? clamp((atlas.a * 255. - 128.) / 127.,0.,1.) : 0.;
  float climate = latitude + continentalCold(p) + .177 * winter - .827;
  float line = 5120. - 3480. * smoothstep(.35,.89,latitude) - 1170. * winter * smoothstep(.18,.72,latitude);
  // Pole-facing slopes get less seasonal sun. Use the stable aspect
  // instead of the preview's time of day so a shadow cannot create snow.
  float aspect = sign(p.y) * slope.y * smoothstep(.27,.58,latitude);
  float melt = 1. - .62 * smoothstep(.15,.92,winter);
  float mountain = smoothstep(max(850.,line - 2180.),line,altitude);
  float alpine = terrainView ? (altitude - line) / 7400.
    : -.32 + .26 * rough + .23 * mineral + .09 * winter;
  alpine += .075 * aspect * melt * (terrainView ? mountain : .30);
  if (max(climate,alpine) < -.17 && mineral < .55) return base;
  float grain = frostGrain(p,pixel);
  float hollow = 0.;
  float cornice = 0.;
  if (terrainView && highlandRect.z > 0. && mountain > 0. && pixel < .0011) {
    vec2 local = highlandUV(uv);
    float detail = highlandCoverage(local, p) * mountain * (1. - smoothstep(.00030,.0011,pixel));
    if (detail > 0.) {
      // The depth mesh is coarser than the grid. Sample the underlying
      // height near the snow line to retain bands on steep rock faces.
      float h = textureGrad(highlands,local,dx / highlandRect.zw,dy / highlandRect.zw).r;
      alpine += detail * clamp((9000. * h - altitude) / 7400.,-.10,.10);
      if (!compactEffects && skyNoiseReady) {
        float nearby = textureLod(highlands,local,2.9).r;
        hollow = detail * smoothstep(.004,.052,nearby - h);
        cornice = detail * smoothstep(.006,.061,h - nearby);
        // Broken snow pockets follow smaller drainage features before
        // fading to the broader seasonal field in the distance.
        float flakes = worldNoise(p * 690. + vec3(.8,3.1,-1.5)).g;
        alpine += .056 * hollow - .033 * cornice + .025 * detail * flakes;
      }
    }
  }
  float plateau = climate - .092 * smoothstep(.54,.94,dry);
  float exposed = smoothstep(.45,.97,rough) * (1. - .60 * hollow);
  float mass = max(plateau,alpine) + .059 * grain - .035 * exposed;
  float pack = smoothstep(-.064,.061,mass);
  float perennial = smoothstep(.55,.99,mineral);
  pack = max(pack,perennial) * (1. - (.19 + .15 * mountain) * exposed - .11 * cornice);
  float ink = smoothstep(.055,.215,dot(base,vec3(.24,.66,.10)));
  vec3 snow = mix(vec3(.61,.733,.811),vec3(.955,.976,.995),
                  clamp(.31 + .56 * pack + .14 * grain + .14 * dry,0.,1.));
  // Preserve country tint and thin ink on political views. Keep more
  // underlying forest colour visible through the early snow.
  float opacity = mix(.37,.94,landBlend) * mix(.78,1.,smoothstep(.05,.45,dry));
  opacity *= land * ink * frostStrength.x * pack;
  return mix(base,snow,min(.95,opacity));
}

// Use a polar plane so neighbouring plates share edges across the dateline.
// Fading out at distance avoids a glittering sub-pixel grid on wide views.
float iceFracture(vec2 q, float pixel) {
  vec2 cell = floor(q), f = fract(q);
  float first = 8., second = 8.;
  for (int y = -1; y <= 1; y++) {
    for (int x = -1; x <= 1; x++) {
      vec2 offset = vec2(float(x),float(y));
      vec3 h = fract((cell + offset).xyx * vec3(.1031,.1030,.0973));
      h += dot(h,h.yzx + 33.33);
      vec2 d = offset + .1 + .8 * fract((h.xx + h.yz) * h.zy) - f;
      float ds = dot(d,d);
      second = min(second,max(first,ds));
      first = min(first,ds);
    }
  }
  float width = max(.012,pixel);
  return (1. - smoothstep(.003,.014 + width,sqrt(second) - sqrt(first))) * min(1.,.043 / width);
}

// Ice on fresh water advances from the banks. Offshore pack forms later
// than the first snowfall and breaks into floes along its mobile margin.
float frozenWater(inout vec3 base, vec3 p, float lake, vec2 bank, float pixel, float water) {
  float latitude = abs(p.y);
  if (latitude < .48 || water <= .001) return 0.;
  float seaWinter = localWinter(p,vec2(.80,.60));
  float lakeWinter = localWinter(p,vec2(.995,.10));
  float cold = continentalCold(p);
  float edge = p.y > 0. ? .935 - .055 * seaWinter : .918 - .056 * seaWinter;
  float sea = latitude - edge + cold * .78;
  float inland = latitude - .873 + .119 * lakeWinter + .87 * cold + .059 * bank.y;
  float fresh = smoothstep(.14,.86,lake);
  float strength = mix(frostStrength.y,frostStrength.z,fresh);
  float margin = mix(sea,inland,fresh);
  if (strength <= 0. || margin < -.135) return 0.;
  float grain = frostGrain(p,pixel);
  vec3 folds = skyNoiseReady ? worldNoise(p * 102.) : vec3(0.);
  float distanceToEdge = margin + grain * mix(.029,.048,fresh) + .011 * folds.b;
  float ice = smoothstep(-.024,.026,distanceToEdge);
  if (ice <= 0.) return 0.;
  float solid = smoothstep(.0,.083,distanceToEdge);
  float veins = 0., chips = 0.;
  if (skyNoiseReady && !compactEffects && pixel < .0014) {
    vec3 floe = worldNoise(p * 395. + .81 * folds);
    float scale = mix(470.,815.,fresh);
    vec2 plates = p.xz * scale + .32 * folds.rg + .067 * floe.bg;
    veins = iceFracture(plates,pixel * scale) * smoothstep(-.53,.25,floe.b);
    chips = floe.g * (1. - smoothstep(.00031,.0014,pixel));
    if (pixel < .00021) {
      float detail = 1. - smoothstep(.000045,.00021,pixel);
      vec3 frost = worldNoise(p * 2170. + floe * .69);
      veins += .34 * detail * (1. - smoothstep(.005,.047 + 930. * pixel,abs(frost.b - max(frost.g,frost.r))));
      chips += .41 * detail * frost.r;
    }
  }
  float leads = smoothstep(.25,.68,.52 * folds.r + .66 * chips + .2 * grain);
  ice *= 1. - mix(.88,.19,fresh) * leads * (1. - .88 * solid);
  ice *= 1. - .47 * veins * (1. - fresh);
  float crust = clamp(.35 + .54 * solid + .23 * grain + .18 * chips,0.,1.);
  vec3 pack = mix(vec3(.33,.56,.67),vec3(.938,.967,.971),crust);
  vec3 glaze = mix(vec3(.126,.34,.455),vec3(.695,.852,.902),crust);
  vec3 surface = mix(pack,glaze,fresh);
  surface += fresh * (.25 * veins + .13 * bank.x);
  float coverage = min(1.,strength * ice) * water;
  base = mix(base, surface, coverage * .94);
  return coverage;
}
`;
