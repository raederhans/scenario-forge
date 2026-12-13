// These palettes suggest architecture at globe scale. The country code
// describes the location of a city and does not track changes in ownership.
const EAST_ASIA = new Set(["CN", "TW", "HK", "MO", "JP", "KR", "KP"]);
const NORTH_AMERICA = new Set(["US", "CA"]);
const EURASIA = new Set(["AM", "AZ", "BY", "EE", "GE", "KG", "KZ", "LT", "LV", "MD",
  "RU", "TJ", "TM", "UA", "UZ"]);
const EUROPE = new Set(["AD", "AL", "AT", "BA", "BE", "BG", "CH", "CZ", "DE", "DK",
  "ES", "FI", "FR", "GB", "GR", "HR", "HU", "IE", "IS", "IT", "LI", "LU", "MC", "ME",
  "MK", "MT", "NL", "NO", "PL", "PT", "RO", "RS", "SE", "SI", "SK", "SM", "VA"]);
const ARID = new Set(["AE", "BH", "DZ", "EG", "IL", "IQ", "IR", "JO", "KW", "LB",
  "LY", "MA", "OM", "PS", "QA", "SA", "SY", "TN", "YE"]);

// Walls and roofs use the same index. The darker profiles help roof
// lines and courtyards remain distinct in an oblique, distant view.
const MATERIALS = {
  timber:      [[.60, .55, .47], [.25, .28, .31]],
  palePlaster: [[.75, .72, .64], [.34, .38, .39]],
  brick:       [[.66, .45, .38], [.43, .28, .23]],
  limestone:   [[.77, .70, .59], [.39, .40, .41]],
  sandstone:   [[.74, .59, .43], [.63, .47, .33]],
  stucco:      [[.81, .76, .65], [.63, .44, .29]],
  concrete:    [[.64, .65, .63], [.41, .44, .43]],
  blueGlass:   [[.44, .59, .66], [.43, .49, .53]],
  greyGlass:   [[.56, .64, .67], [.48, .52, .53]],
  darkStone:   [[.52, .49, .45], [.30, .30, .30]],
  slate:       [[.69, .68, .64], [.35, .40, .46]],
};

export const EXTRA_PAINT = Object.values(MATERIALS).map(([wall]) => wall);
export const EXTRA_ROOF_PAINT = Object.values(MATERIALS).map(([, roof]) => roof);
const PAINT = Object.fromEntries(Object.keys(MATERIALS).map((name, i) => [name, i + 7]));

const PROFILES = {
  eastAsia: {
    prewar: { roadPattern: "irregular", core: "tileHouse", edge: "tileHouse", paints: ["timber", "palePlaster", "brick"],
      width: .97, length: 1.12, height: .87, windows: .68 },
    midcentury: { roadPattern: "grid", core: "streetWall", edge: "tileHouse", paints: ["timber", "palePlaster", "darkStone"],
      width: 1.04, length: 1.10, height: .91, windows: .70 },
    contemporary: { roadPattern: "grid", core: "slab", edge: "tileHouse", paints: ["palePlaster", "slate", "timber"], towers: ["blueGlass", "greyGlass"],
      width: .99, length: 1.03, height: 1.00, towerHeight: 1.17, windows: .94 },
  },
  europe: {
    prewar: { roadPattern: "irregular", core: "streetWall", edge: "streetWall", paints: ["limestone", "stucco", "brick", "slate"],
      width: 1.28, length: .96, height: 1.10, windows: .92 },
    midcentury: { roadPattern: "irregular", core: "streetWall", edge: "slab", paints: ["limestone", "concrete", "brick", "slate"],
      width: 1.22, length: .96, height: 1.02, windows: .82 },
    contemporary: { roadPattern: "irregular", core: "streetWall", edge: "streetWall", paints: ["limestone", "slate", "stucco", "brick"], towers: ["greyGlass", "limestone"],
      width: 1.19, length: .92, height: 1.03, towerHeight: .75, windows: .87 },
  },
  eurasia: {
    prewar: { roadPattern: "irregular", core: "streetWall", edge: "tileHouse", paints: ["brick", "slate", "palePlaster"],
      width: 1.11, length: .94, height: .94, windows: .80 },
    midcentury: { roadPattern: "superblock", core: "slab", edge: "slab", paints: ["concrete", "palePlaster", "darkStone"],
      width: 1.39, length: .79, height: 1.25, windows: .88 },
    contemporary: { roadPattern: "superblock", core: "slab", edge: "streetWall", paints: ["concrete", "slate", "brick"], towers: ["greyGlass", "concrete"],
      width: 1.31, length: .86, height: 1.16, towerHeight: .91, windows: .85 },
  },
  northAmerica: {
    prewar: { roadPattern: "grid", core: "streetWall", edge: "shed", paints: ["brick", "limestone", "darkStone"],
      width: 1.11, length: .94, height: 1.08, windows: .73 },
    midcentury: { roadPattern: "grid", core: "slab", edge: "shed", paints: ["brick", "concrete", "limestone"],
      width: 1.14, length: .91, height: 1.16, windows: .82 },
    contemporary: { roadPattern: "grid", core: "slab", edge: "house", paints: ["concrete", "brick", "palePlaster"], towers: ["greyGlass", "blueGlass"],
      width: 1.00, length: .91, height: .92, towerHeight: 1.24, windows: .92 },
  },
  arid: {
    prewar: { roadPattern: "irregular", core: "courtyard", edge: "courtyard", paints: ["sandstone", "stucco", "limestone"],
      width: 1.16, length: 1.14, height: .83, windows: .46 },
    midcentury: { roadPattern: "irregular", core: "courtyard", edge: "slab", paints: ["sandstone", "stucco", "palePlaster"],
      width: 1.14, length: 1.09, height: .94, windows: .64 },
    contemporary: { roadPattern: "grid", core: "courtyard", edge: "slab", paints: ["sandstone", "limestone", "stucco"], towers: ["blueGlass", "limestone"],
      width: 1.09, length: 1.10, height: .88, towerHeight: 1.03, windows: .79 },
  },
  generic: {
    prewar: { roadPattern: "irregular", core: "streetWall", edge: "house", paints: ["palePlaster", "brick", "stucco"],
      width: 1.03, length: 1.04, height: .97, windows: .74 },
    midcentury: { roadPattern: "grid", core: "slab", edge: "house", paints: ["brick", "concrete", "palePlaster"],
      width: 1.09, length: 1.08, height: 1.02, windows: .82 },
    contemporary: { roadPattern: "grid", core: "slab", edge: "house", paints: ["palePlaster", "brick", "concrete"], towers: ["blueGlass", "greyGlass"],
      width: 1.05, length: 1.00, height: 1.00, towerHeight: 1, windows: .83 },
  },
};

function cityRegion(city) {
  const country = String(city.countryCode || "").toUpperCase();
  if (EAST_ASIA.has(country)) return "eastAsia";
  if (NORTH_AMERICA.has(country)) return "northAmerica";
  if (EURASIA.has(country)) return "eurasia";
  if (EUROPE.has(country)) return "europe";
  if (ARID.has(country)) return "arid";
  if (/^[A-Z]{2}$/.test(country) && country !== "XX" && country !== "ZZ") return "generic";

  // Older settlement catalogs can omit an ISO code. Approximate broad
  // regions for those points. An authored code always takes precedence.
  const [lon, lat] = city.coordinates || [];
  if (lon > 102 && lon < 146 && lat > 21 && lat < 46) return "eastAsia";
  if (lon > -140 && lon < -53 && lat > 30 && lat < 64) return "northAmerica";
  if (lon > 29 && lon < 179 && lat > 48 && lat < 72) return "eurasia";
  if (lon > -12 && lon < 30 && lat > 36 && lat < 68) return "europe";
  if (lon > -15 && lon < 62 && lat > 20 && lat < 36) return "arid";
  return "generic";
}

export function cityStyle(city, year, historical = false) {
  const region = cityRegion(city);
  const era = Number.isFinite(year) && year > 0
    ? year < 1946 ? "prewar" : year < 1986 ? "midcentury" : "contemporary"
    : historical ? "prewar" : "contemporary";
  return { id: region + "-" + era, region, era, ...PROFILES[region][era] };
}

export function styleBuilding(style, part, { core, random, rank }) {
  const tower = part.shape === "tower";
  const town = rank === "town" || rank === "small";
  const palette = tower && style.towers ? style.towers : style.paints;
  const paint = PAINT[palette[Math.floor(random() * palette.length)]];
  const widthJitter = .92 + .16 * random();
  const tall = style.era === "contemporary" ? 2.2 : .33;
  // Reserve the original tower silhouette for the main skyline and for
  // the one imported block installed by the globe model renderer.
  const shape = tower ? part.shape : !town && core > .39 ? style.core : style.edge;
  return {
    ...part,
    shape,
    width: part.width * (tower ? 1 : style.width) * widthJitter,
    length: part.length * (tower ? 1 : style.length),
    height: Math.min(tall, part.height * (tower ? (style.towerHeight || 1) : style.height)),
    paint,
    windows: Math.min(1, part.windows * style.windows),
  };
}

export const STYLE_SHAPES = ["tileHouse", "streetWall", "slab", "courtyard", "shed"];

export function addStyleMeshes({ add, box, face, uv }) {
  const triangleUV = uv.slice(0, 3);
  const roofUV = uv.map(([u, v]) => [u + 4, v]);
  const roofQuad = (a, b, c, d) => face([a, b, c, d], roofUV);
  const roofTop = (x0, x1, y0, y1, z) => roofQuad([x0,y0,z], [x1,y0,z], [x1,y1,z], [x0,y1,z]);

  add("tileHouse", () => {
    box(-.46, .46, -.43, .43, -.37, .58, false);
    const frontLeft = [-.53, -.52, .61], frontRight = [.53, -.52, .61];
    const backLeft = [-.53, .52, .61], backRight = [.53, .52, .61];
    const ridgeLeft = [-.37, 0, 1], ridgeRight = [.37, 0, 1];
    const kneeFrontLeft = [-.46, -.26, .73], kneeFrontRight = [.46, -.26, .73];
    const kneeBackLeft = [-.46, .26, .73], kneeBackRight = [.46, .26, .73];
    roofQuad(frontLeft, frontRight, kneeFrontRight, kneeFrontLeft);
    roofQuad(kneeFrontLeft, kneeFrontRight, ridgeRight, ridgeLeft);
    roofQuad(backRight, backLeft, kneeBackLeft, kneeBackRight);
    roofQuad(kneeBackRight, kneeBackLeft, ridgeLeft, ridgeRight);
    face([backLeft, frontLeft, kneeFrontLeft, ridgeLeft, kneeBackLeft], [...roofUV, roofUV[0]]);
    face([frontRight, backRight, kneeBackRight, ridgeRight, kneeFrontRight], [...roofUV, roofUV[0]]);
  });

  add("streetWall", () => {
    box(-.50, .50, -.46, .46, -.32, .75, false);
    const lower = [[-.52,-.48,.75],[.52,-.48,.75],[.52,.48,.75],[-.52,.48,.75]];
    const upper = [[-.42,-.23,.97],[.42,-.23,.97],[.42,.23,.97],[-.42,.23,.97]];
    for (let i = 0; i < lower.length; i++) {
      const j = (i + 1) % lower.length;
      roofQuad(lower[i], lower[j], upper[j], upper[i]);
    }
    face(upper, roofUV);
  });

  add("slab", () => {
    box(-.50, .50, -.48, .48, -.40, .88, false);
    roofTop(-.50, .50, -.48, .48, .88);
    box(-.25, .18, -.24, .15, .88, .98, false);
    roofTop(-.25, .18, -.24, .15, .98);
  });

  add("courtyard", () => {
    // Four connected walls frame a recess. From low angles the near wall
    // still forms a continuous street frontage.
    for (const [x0, x1, y0, y1, z] of [
      [-.50, .50, -.50, -.24, .94], [-.50, .50, .24, .50, .82],
      [-.50, -.28, -.24, .24, .83], [.28, .50, -.24, .24, .89],
    ]) {
      box(x0, x1, y0, y1, -.30, z, false);
      roofTop(x0, x1, y0, y1, z);
    }
  });

  add("shed", () => {
    box(-.50, .50, -.47, .47, -.26, .63, false);
    for (const [left, right] of [[-.50, 0], [0, .50]]) {
      const frontLeft = [left,-.47,.63], frontRight = [right,-.47,.63];
      const backLeft = [left,.47,.63], backRight = [right,.47,.63];
      const ridgeFront = [right-.08,-.47,.98], ridgeBack = [right-.08,.47,.98];
      roofQuad(frontLeft, ridgeFront, ridgeBack, backLeft);
      roofQuad(ridgeFront, frontRight, backRight, ridgeBack);
      face([frontLeft, frontRight, ridgeFront], triangleUV);
      face([backRight, backLeft, ridgeBack], triangleUV);
    }
  });
}
