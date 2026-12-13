import test from "node:test";
import assert from "node:assert/strict";
import { chooseShore, readShore, shoreRect } from "../js/core/globe/globe_shore.js";

const view = (center, zoom = 59) => ({ center, zoom, width: 2850, height: 1315, radius: zoom * 525 });

test("terrain selects only a nearby supported inset and registers it north-up", () => {
  for (const [id, center] of [
    ["yangtze", [120.64, 31.91]], ["nile", [30.85, 30.91]],
    ["amazon", [-52.43, -1.32]], ["tokyo", [139.73, 35.67]],
    ["ganges", [89.4, 21.88]], ["manaus", [-60.1, -3.15]],
    ["sydney", [151.21, -33.85]], ["new_york", [-73.99, 40.75]],
  ]) {
    const region = chooseShore(view(center), 4096);
    assert.equal(region.id, id);
    assert.equal(chooseShore(view(center, 13), 4096), null);
    assert.equal(chooseShore(view(center), Math.max(region.width, region.height) - 1), null);
    const [u, v, width, height] = shoreRect(region);
    const [w, s, e, n] = region.bounds;
    assert.ok(Math.abs(u * 360 - 180 - w) < 1e-8 && Math.abs((u + width) * 360 - 180 - e) < 1e-8);
    assert.ok(Math.abs(90 - v * 180 - n) < 1e-8 && Math.abs(90 - (v + height) * 180 - s) < 1e-8);
  }
  assert.equal(chooseShore(view([179.9, -20]), 4096), null);
  assert.equal(chooseShore(view([86.9, 27.96]), 4096), null);
});

test("corrupt or superseded shore images are closed and never published", async t => {
  const region = chooseShore(view([120.64, 31.91]), 4096);
  const previous = Object.getOwnPropertyDescriptor(globalThis, "createImageBitmap");
  t.after(() => {
    if (previous) Object.defineProperty(globalThis, "createImageBitmap", previous);
    else delete globalThis.createImageBitmap;
  });
  const controller = new AbortController();
  let closed = 0;
  const close = () => closed++;
  t.mock.method(globalThis, "fetch", async (url, options) => {
    assert.equal(options.signal, controller.signal);
    assert.ok(url.pathname.endsWith("/vendor/textures/globe/shore/yangtze.webp"));
    return { ok: true, blob: async () => ({}) };
  });
  globalThis.createImageBitmap = async () => ({ width: 12, height: 12, close });
  assert.equal(await readShore(region, controller.signal), null);
  assert.equal(closed, 1);
  globalThis.createImageBitmap = async () => {
    controller.abort();
    return { ...region, close };
  };
  assert.equal(await readShore(region, controller.signal), null);
  assert.equal(closed, 2);
});
