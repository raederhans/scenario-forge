const { test, expect } = require("@playwright/test");

test("soft bathymetry matches direct shading across export seams and surface resizes", async ({ page }) => {
  // Use a blank same-origin document so this shader check needs no map startup.
  await page.route("**/app/", route => route.fulfill({ contentType: "text/html", body: "<!doctype html>" }));
  await page.goto("/app/");
  const results = await page.evaluate(async () => {
    const { createBathymetryTextureRenderer } = await import("./js/core/renderer/bathymetry_texture_renderer.js");
    const { buildBathymetryColorRamp } = await import("./js/core/renderer/bathymetry_texture_palette.js");
    const createCanvas = (width, height) => Object.assign(document.createElement("canvas"), { width, height });
    const image = { width: 96, height: 48, data: Uint8Array.from({ length: 96 * 48 }, (_, i) => (i * 47) % 251) };
    const source = {
      getOverview: () => image, getLoadedTiles: () => new Map(), getCapacity: () => 1,
      getManifest: () => ({ encoding: { max_depth_m: 11000 }, tiles: { tile_size: 2, present: [] } }),
    };
    const ramp = buildBathymetryColorRamp({ baseRgb: { r: 170, g: 218, b: 255 }, scale: 1 });
    const renderers = [false, true].map(failAllocation => {
      let gl;
      const renderer = createBathymetryTextureRenderer({
        createCanvas,
        getWebGL2Context(canvas) {
          gl = canvas.getContext("webgl2", { premultipliedAlpha: false });
          if (failAllocation) gl.createFramebuffer = () => null;
          return gl;
        },
      });
      renderer.prewarm();
      return { renderer, check: () => gl.getError() };
    });
    const cases = [];
    try {
      for (const [width, height, scale, preset] of [
        [2105, 72, 450, "bathymetry_soft"], [87, 2087, 981, "bathymetry_soft"],
        [313, 149, 50, "bathymetry_contours"], [313, 149, 50, "bathymetry_soft"],
      ]) {
        const pixels = renderers.map(({ renderer, check }) => {
          const { canvas, backend } = renderer.render({
            width, height, source, ramp, preset, detail: false, waitForGpu: true, contourStrength: 0.6,
            projectionParams: { scale, offsetX: width / 2, offsetY: height / 2, rotation: 0.173 },
            transform: { a: 1, b: 0, c: 0, d: 1, e: 1.25, f: -2.5 },
          });
          if (backend !== "webgl2" || check()) throw new Error("WebGL2 bathymetry failed");
          return canvas.getContext("2d").getImageData(0, 0, width, height).data;
        });
        if (!pixels[0].some(v => v)) throw new Error("Empty depth surface");
        cases.push(pixels[0].findIndex((value, i) => value !== pixels[1][i]));
      }
    } finally {
      for (const { renderer } of renderers) renderer.dispose();
    }
    return cases;
  });
  expect(results).toEqual([-1, -1, -1, -1]);
});
