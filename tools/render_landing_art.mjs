// Render the README and link cards from the same globe, fonts and map as the site.
// The browser sees only local landing/ assets. No development server is required.
import { writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright";

const ROOT = fileURLToPath(new URL("../", import.meta.url));
const LANDING = path.join(ROOT, "landing");
const ASSETS = path.join(LANDING, "assets");
const README = path.join(ROOT, "docs", "readme");

async function openAtlas(browser) {
  const context = await browser.newContext({
    viewport: { width: 1800, height: 690 }, locale: "en-US", reducedMotion: "reduce",
  });
  const page = await context.newPage();
  await page.route("**/*", async (route) => {
    const { origin, pathname } = new URL(route.request().url());
    const target = path.resolve(LANDING, "." + (pathname === "/" ? "/index.html" : pathname));
    if (origin !== "http://localhost" || !target.startsWith(LANDING + path.sep)) return route.abort();
    // The fallback frame is an output, so rendering from a clean set of plates
    // must not require an existing poster. Its layer is invisible in the shot.
    if (pathname === "/assets/hero-atlas-poster.webp") return route.fulfill({ status: 204 });
    return route.fulfill({ path: target });
  });
  await page.goto("http://localhost/");
  await page.locator(".globe-ready.map-ready").waitFor();
  await page.evaluate(() => document.fonts.ready);
  return page;
}

// Canvas encodes a real rendered frame, including WebGL, without a native image library.
async function encode(page, png, quality = .94) {
  return page.evaluate(async ({ data, quality }) => {
    const image = new Image();
    image.src = "data:image/png;base64," + data;
    await image.decode();
    // The page can be either HTML or the standalone Japan SVG document.
    const canvas = document.createElementNS("http://www.w3.org/1999/xhtml", "canvas");
    canvas.width = image.width;
    canvas.height = image.height;
    canvas.getContext("2d").drawImage(image, 0, 0);
    return canvas.toDataURL("image/webp", quality);
  }, { data: png.toString("base64"), quality });
}

// Give first paint and a script-free visit the same globe silhouette.
async function poster(page) {
  const style = await page.addStyleTag({ content: `
    html, body { background: transparent; }
    body * { visibility: hidden !important; }
    .planet { width: 720px; }
    .planet__globe { visibility: visible !important; opacity: 1; }
  ` });
  const png = await page.locator("[data-globe]").screenshot({ omitBackground: true });
  const data = await encode(page, png, .88);
  await style.evaluate(node => node.remove());
  await writeFile(path.join(ASSETS, "hero-atlas-poster.webp"), Buffer.from(data.split(",")[1], "base64"));
}

// Keep the title, sky and dial sharp as the sun sets. A second WebGL
// exposure of just the globe is enough for the entire day/night cycle.
async function nightExposure(page, x, y, diameter) {
  const clip = { x: x - diameter / 2, y: y - diameter / 2, width: diameter, height: diameter };
  async function switchLight() {
    await page.locator("[data-night]").evaluate(async button => {
      button.click();
      await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    });
  }
  await switchLight();
  const data = await encode(page, await page.screenshot({ clip }), .9);
  await switchLight();
  return `
  <clipPath id="earth"><circle cx="${x}" cy="${y}" r="${diameter * .46}"/></clipPath>
  <image class="night" opacity="0" clip-path="url(#earth)" x="${clip.x}" y="${clip.y}"
         width="${diameter}" height="${diameter}" xlink:href="${data}"/>`;
}

async function cover(page, social) {
  const width = social ? 1200 : 1800, height = social ? 630 : 690;
  const diameter = social ? 550 : 626;
  const x = social ? 865 : 1282, y = height / 2;
  await page.setViewportSize({ width, height });
  const style = await page.addStyleTag({ content: `
    .hero { display: block; padding: 0; height: 100vh; min-height: 0 }
    .hero__inner { height: 100%; padding: 0 }
    .nav, .scrubber, .actions, .hero__intro, .planet__hint, .planet__tools, .planet__orbit i { display: none }
    .planet { width: ${diameter}px; top: 50%; left: ${x}px; }
    .caption--hero { margin: 0 0 0 ${social ? 72 : 132}px; padding: 0; transform: translateY(3%) }
    .caption--hero .eyebrow { gap: 24px; font-size: ${social ? 16 : 20}px; letter-spacing: .25em; margin-bottom: ${social ? 36 : 45}px; }
    .caption--hero .eyebrow::before { width: ${social ? 52 : 66}px; height: ${social ? 52 : 66}px; background: url("./assets/favicon.svg") center / contain no-repeat; }
    h1 { font-size: ${social ? 134 : 188}px; line-height: .9; }
    h1 em { font-size: 1.07em; }
    .hero__space::before { right: -34%; }
    .hero__space::after { right: -36%; }
  ` });
  await page.evaluate(async () => {
    document.querySelector("h1 span").textContent = "Scenario";
    document.querySelector("h1 em").textContent = "Forge";
    await document.fonts.ready;
    await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
  });
  const data = await encode(page, await page.screenshot());
  const night = social ? "" : await nightExposure(page, x, y, diameter);
  await style.evaluate(node => node.remove());

  // A script-free orbital light, also visible on GitHub. Hide the far side of
  // the ellipse behind the planet. Printing and reduced motion keep it still.
  const rx = diameter * .735, ry = diameter * .23;
  const orbit = `
  <g transform="translate(${x} ${y}) rotate(-24)">
    <clipPath id="arc"><path d="M-510-180H-240L-215 0H215L240-180H510V180H-510Z"/></clipPath>
    <g clip-path="url(#arc)">
      <g transform="scale(${rx} ${ry})">
        <g class="satellite" transform="rotate(116)">
          <g transform="translate(1 0)"><g class="light" transform="rotate(-116)">
            <g transform="scale(${1/rx} ${1/ry})">
              <circle r="23" fill="url(#glow)"/><circle r="5" fill="#fff4d7"/>
            </g>
          </g></g>
        </g>
      </g>
    </g>
  </g>`;
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">
  <title>Scenario Forge · Political Map Studio</title>
  <defs>
    <radialGradient id="glow"><stop stop-color="#ffe0a7"/><stop offset=".32" stop-color="#ffb758" stop-opacity=".5"/><stop offset="1" stop-color="#ffb758" stop-opacity="0"/></radialGradient>
  </defs>${social ? "" : `
  <style>
    @media screen and (prefers-reduced-motion: no-preference) {
      .night { animation: nightfall 24s ease-in-out infinite; }
      @keyframes nightfall { 0%, 16%, 88%, 100% { opacity: 0 } 46%, 58% { opacity: 1 } }
      .satellite, .light { animation: orbit 36s linear infinite; }
      .light { animation-name: counter; }
      @keyframes counter { from { transform: rotate(-116deg) } to { transform: rotate(244deg) } }
      @keyframes orbit { from { transform: rotate(116deg) } to { transform: rotate(-244deg) } }
    }
  </style>`}
  <image width="${width}" height="${height}" xlink:href="${data}"/>${night}${orbit}
</svg>
`;
  await writeFile(social ? path.join(ASSETS, "social-preview.svg") : path.join(README, "atlas-cover.svg"), svg);
  if (social) {
    const card = await page.context().newPage();
    await card.setViewportSize({ width, height });
    await card.setContent(`<!doctype html><body style="margin:0">${svg}</body>`);
    await card.screenshot({ path: path.join(ASSETS, "social-preview.png") });
    await card.close();
  }
}

// Crop the actual sample maps to keep the area of interest legible even in
// GitHub's narrow README column. The coordinates are measured in card pixels.
const plates = [
  ["blank", "Blank", "hero-blank", 1440, -320, -372],
  ["modern", "2026", "work-atlas-japan-corridor", 930, -130, -96],
  ["1936", "1936", "hero-hoi4-1936", 1300, -218, -251],
  ["1939", "1939", "showcase-labels-lines", 850, -104, -72],
  ["1962", "1962", "work-alt-history-med", 950, -145, -146],
  ["rcw", "1919", "world-rcw-1919", 1570, -30, -283],
];

async function postcards(page) {
  await page.setViewportSize({ width: 640, height: 360 });
  await page.addStyleTag({ content: `
    body > :not(.plate) { display: none }
    .plate { position: fixed; inset: 0; background: #0b131c; overflow: hidden; }
    .plate::after {
      content: ""; position: absolute; inset: 0;
      background: linear-gradient(20deg, #06111d 1%, #06111db8 16%, transparent 52%),
                  radial-gradient(ellipse 85% 80% at 52% 38%, transparent 45%, #07162655);
    }
    .plate img { position: absolute; max-width: none }
    .plate strong {
      position: absolute; z-index: 1; left: 38px; bottom: 22px;
      font: 450 76px/1 var(--display); color: var(--paper); letter-spacing: -.03em;
    }
    .plate strong::before {
      content: ""; display: block; width: 58px; height: 3px;
      margin-bottom: 18px; background: var(--gold);
    }
  ` });
  for (const [id, year, name, width, left, top] of plates) {
    await page.evaluate(async ({ name, year, width, left, top }) => {
      document.querySelector(".plate")?.remove();
      const card = document.createElement("div");
      card.className = "plate";
      const image = new Image();
      image.src = `./assets/${name}.webp`;
      image.width = width;
      image.style.left = left + "px";
      image.style.top = top + "px";
      const title = document.createElement("strong");
      title.textContent = year;
      card.append(image, title);
      document.body.append(card);
      await image.decode();
      await document.fonts.ready;
    }, { name, year, width, left, top });
    const data = await encode(page, await page.screenshot(), .88);
    await writeFile(path.join(README, `sample-${id}.webp`), Buffer.from(data.split(",")[1], "base64"));
  }
}

// A square cut of the Japan atlas fits both the narrow stage beside the
// scenario list and the one above it on phones. Keep its data layers intact.
async function japanPreview(page) {
  const size = 1440;
  await page.setViewportSize({ width: size, height: size });
  await page.goto("http://localhost/assets/japan-preview-night.svg");
  await page.evaluate(() => {
    const map = document.documentElement;
    map.setAttribute("viewBox", "94 -26 492 492");
    map.querySelector('[data-layer="legend"]').remove();
    const sea = map.querySelector(".sea");
    sea.setAttribute("y", "-26");
    sea.setAttribute("height", "492");
    map.querySelector("style").textContent += `
      .sea { fill: #122736; }
      .rail { stroke: #a2c2d9; opacity: .46; }
      .main-corridor { stroke: #eec27e; opacity: .9; }
      .road { stroke: #eec27e; opacity: .25; }
      .night-light { fill: #ffd794; opacity: 1; }
    `;
  });
  const data = await encode(page, await page.screenshot(), .91);
  await writeFile(path.join(ASSETS, "hero-japan-night.webp"), Buffer.from(data.split(",")[1], "base64"));
}

const browser = await chromium.launch({
  executablePath: process.env.CHROMIUM_PATH, args: ["--enable-unsafe-swiftshader"],
});
try {
  const page = await openAtlas(browser);
  await poster(page);
  await cover(page, false);
  await cover(page, true);
  await postcards(page);
  await japanPreview(page);
} finally {
  await browser.close();
}
