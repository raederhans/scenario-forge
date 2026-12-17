import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createSwitchPrefetch } from "../js/core/scenario/switch_prefetch.js";
import { isScenarioFrameReady, waitForScenarioFrame, hasPublishedView, showScenarioSwitchCover } from "../js/ui/scenario_switch_cover.js";
import { setStartupPreview } from "../js/bootstrap/startup_boot_overlay.js";
import { createSpecialZonesWorkbenchController } from "../js/ui/toolbar/special_zones_workbench_controller.js";
import { serializeSpecialZoneLayersState } from "../js/core/special_zone_layers.js";
import { harness } from "./helpers/toolbar_document_fixture.mjs";

test("every registered scenario shows its current boot preview and clears it on a mismatch or shared project", ctx => {
  const { add } = harness(ctx);
  document.baseURI = "https://example.test/repo/app/?default_scenario=rcw_1919";
  const overlay = add("div", document.body, "bootOverlay");
  const properties = new Map();
  overlay.style.setProperty = (name, value) => properties.set(name, value);
  overlay.style.removeProperty = name => properties.delete(name);
  const read = path => JSON.parse(readFileSync(new URL("../" + path, import.meta.url), "utf8"));
  for (const { scenario_id: id, manifest_url } of read("data/scenarios/index.json").scenarios) {
    const manifest = read(manifest_url);
    setStartupPreview(id, manifest);
    const preview = properties.get("--scenario-preview");
    assert.ok(preview?.startsWith(`url("https://example.test/repo/app/css/art/scenarios/${id}.webp`),
      `Missing or outdated preview for ${id}. Run tools/build_scenario_previews.mjs on the latest Pages app.`);
    setStartupPreview("other", manifest);
    assert.equal(properties.size, 0);
    setStartupPreview(id, { ...manifest, baseline_hash: "changed" });
    assert.equal(properties.size, 0);
    setStartupPreview(id, manifest);
    setStartupPreview();
    assert.equal(properties.size, 0);
  }
});

test("a switch accepts only current exact pixels and waits for chunk promotion", async ctx => {
  const transform = { k: 2, x: 1, y: 4 };
  const frame = { presented: true, scenarioId: "B", requestId: 3, frameMode: "exact",
    sceneGeneration: 2, scenarioDataGeneration: 1, colorRevision: 3, transform, selectionVersion: 1 };
  const state = { activeScenarioId: "B", latestScenarioApplyRequestId: 3,
    landData: { features: [{}] }, zoomTransform: transform, firstVisibleFramePainted: true,
    sceneGeneration: 2, scenarioDataGeneration: 1, colorRevision: 3, renderPassCache: { lastFrame: frame } };
  const ready = () => isScenarioFrameReady(state, "B", 3);
  assert.ok(ready()); // single package, regional or blank
  for (const patch of [{ scenarioId: "A" }, { requestId: 2 }, { sceneGeneration: 1 },
    { colorRevision: 4 }, { scenarioDataGeneration: 0 }, { transform: { ...transform, x: 2 } },
    { presented: false }, { frameMode: "base-visible" }]) {
    state.renderPassCache.lastFrame = { ...frame, ...patch };
    assert.equal(ready(), false);
  }
  state.renderPassCache.lastFrame = frame;
  state.activeScenarioManifest = { detail_chunk_manifest_url: "registry" };
  assert.equal(ready(), false);
  state.scenarioPoliticalChunkData = state.landData;
  state.runtimeChunkLoadState = { selectionVersion: 1 };
  assert.equal(ready(), false);
  frame.politicalReady = true;
  assert.ok(ready());
  state.runtimeChunkLoadState.pendingVisualPromotion = {};
  assert.equal(ready(), false);
  harness(ctx);
  const controller = new AbortController();
  globalThis.requestAnimationFrame = () => 1;
  const wait = waitForScenarioFrame(state, "B", 3, controller.signal);
  controller.abort();
  assert.equal(await wait, "superseded");
  assert.equal(await waitForScenarioFrame(state, "B", 3, new AbortController().signal, 1), "timeout");
});

test("one selected manifest overlaps only its global coarse chunk and is consumed once", async () => {
  const client = { json() {} };
  const calls = [];
  const manifest = { scenario_id: "B", detail_chunk_manifest_url: "registry" };
  const base = { layer: "political", lod: "coarse", global_coverage: true, byte_size: 123, url: "base" };
  const registry = { scenario_id: "B", chunks: [{ ...base, byte_size: 9e6, url: "huge" },
    { ...base, lod: "detail", url: "detail" }, base] };
  const warmer = createSwitchPrefetch({
    loadManifest: async () => ({ payload: manifest }),
    loadChunk: async url => {
      calls.push(url);
      return { payload: url === "registry" ? registry : "geometry" };
    },
  });
  warmer.prepare("B", "url", client);
  assert.equal(warmer.take("A", "url", client), null);
  const { payload } = await warmer.take("B", "url", client);
  assert.equal(warmer.take("B", "url", client), null);
  assert.equal((await warmer.read(payload, "registry", {})).payload, registry);
  assert.equal((await warmer.read(payload, "base", {})).payload, "geometry");
  assert.deepEqual(calls, ["registry", "base"]);
  await warmer.read({ ...manifest }, "base", {});
  assert.equal(calls.length, 3);
});

test("changing targets aborts speculative work and a failed speculation retries on demand", async () => {
  const client = { json() {} };
  const manifest = { scenario_id: "A", detail_chunk_manifest_url: "registry" };
  let signal;
  const warmer = createSwitchPrefetch({
    loadManifest: async () => ({ payload: manifest }),
    loadChunk: async (url, options) => {
      if (options.signal) { signal = options.signal; throw Error("offline"); }
      return { payload: "retry" };
    },
  });
  warmer.prepare("A", "first", client);
  await Promise.resolve();
  warmer.prepare("B", "second", client);
  assert.ok(signal.aborted);
  assert.equal(await warmer.take("B", "second", client), null);
  assert.equal((await warmer.read(manifest, "registry", {})).payload, "retry");
});

test("selecting a dense zone shares unchanged members and records one reversible change", ctx => {
  const { add } = harness(ctx);
  const create = document.createElement.bind(document);
  document.createElement = tag => {
    const el = create(tag);
    if (tag === "select") el.options = el.children;
    return el;
  };
  const container = add();
  const ids = Array.from({ length: 3000 }, (_, i) => "p" + i);
  const state = { specialZoneLayers: { activeLayerId: "a",
    layers: [{ id: "a", name: "A", memberFeatureIds: ["p1"] }, { id: "b", name: "B", memberFeatureIds: ids }] },
    landIndex: new Map(ids.map(id => [id, { id }])), currentLanguage: "en", showSpecialZones: false };
  const history = [];
  let dirty = 0, renders = 0;
  const workbench = createSpecialZonesWorkbenchController({
    runtimeState: state, container, captureHistoryState: () => state.specialZoneLayers,
    pushHistoryEntry: entry => history.push(entry), markDirty: () => dirty++, render: () => renders++,
  });
  workbench.renderSpecialZonesWorkbenchUi();
  const original = state.specialZoneLayers;
  const buttons = container.querySelectorAll(".special-zone-layer-select");
  assert.equal(buttons.length, 2);
  buttons[1].click();
  buttons[1].click();
  assert.equal(history.length, 1);
  assert.equal(dirty, 1);
  assert.equal(renders, 0);
  assert.equal(history[0].before.activeLayerId, "a");
  assert.equal(history[0].after.activeLayerId, "b");
  assert.equal(state.specialZoneLayers.layers, original.layers);
  assert.equal(serializeSpecialZoneLayersState(state.specialZoneLayers).activeLayerId, "b");
  assert.equal(state.specialZoneLayers.layers[1].memberFeatureIds.length, ids.length);
  assert.equal(buttons[1].getAttribute("aria-pressed"), "true");
  state.showSpecialZones = true;
  buttons[0].click();
  assert.equal(renders, 1);
  assert.equal(history.length, 2);
});

test("unpublished or displaced raster views do not uncover the map", () => {
  const view = { x: 1, y: 2, k: 3 };
  const raster = { selected: true, actualBackend: "raster", scene: { view } };
  assert.ok(hasPublishedView(raster, view));
  assert.ok(!hasPublishedView(raster, { ...view, x: 30 }));
  assert.ok(!hasPublishedView({ ...raster, scene: { view, publicationPending: true } }, view));
  assert.ok(hasPublishedView({ selected: false }, view));
});

test("the switch cover copies visible surfaces once, blocks dismissal and releases pixels on abort", ctx => {
  const { add, doc } = harness(ctx);
  const copied = [];
  const map = add("div", doc.body, "mapContainer");
  map.getBoundingClientRect = () => ({ width: 900, height: 600, left: 20, top: 40 });
  for (const id of ["colorCanvas", "lineCanvas", "mapTitleCanvas"]) {
    const source = add("canvas", map, id);
    source.width = 3600;
    source.height = 2400;
    if (id === "mapTitleCanvas") source.style.display = "none";
  }
  const create = doc.createElement.bind(doc);
  doc.createElement = tag => {
    const element = create(tag);
    if (tag === "canvas") element.getContext = () => ({ drawImage: source => copied.push(source.id) });
    if (tag === "dialog") {
      element.showModal = () => { element.open = true; };
      element.close = () => { element.open = false; };
    }
    return element;
  };
  const controller = new AbortController();
  const close = showScenarioSwitchCover("1919", controller.signal);
  const dialog = doc.querySelector(".scenario-switch-cover");
  const pixels = dialog.children[0];
  assert.equal(dialog.open, true);
  assert.equal(dialog.style.left, "20px");
  assert.deepEqual(copied, ["colorCanvas", "lineCanvas"]);
  assert.ok(pixels.width * pixels.height < 2500000);
  let blocked = false;
  dialog.fire("cancel", { preventDefault() { blocked = true; } });
  assert.equal(blocked, true);
  controller.abort();
  close();
  assert.equal(pixels.width, 0);
  assert.equal(dialog.open, false);
  assert.equal(doc.querySelector(".scenario-switch-cover"), null);
});
