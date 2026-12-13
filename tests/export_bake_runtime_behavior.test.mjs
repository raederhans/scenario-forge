import test from "node:test";
import assert from "node:assert/strict";
import { createExportBakeRuntime } from "../js/ui/toolbar/export_bake_runtime.js";
import { getExportAnnotationCountSummary } from "../js/ui/toolbar/export_workbench_controller.js";
import { ensureExportWorkbenchUiState } from "../js/core/state/actions/export_workbench_actions.js";
import { Node } from "./helpers/toolbar_document_fixture.mjs";

function createHarness(overrides = {}) {
  const state = {
    colorCanvas: { width: 200, height: 100 },
    renderPassCache: { signatures: { borders: "first" } },
  };
  const document = { getElementById: () => null, createElement: () => ({ getContext: () => ({ drawImage() {} }) }) };
  const runtime = createExportBakeRuntime({
    state,
    document,
    ensureExportWorkbenchUiState: () => ensureExportWorkbenchUiState(state),
    renderPassNames: ["background", "political", "lineEffects", "borders", "labels"],
    ensureScenarioPoliticalDetailForExport() {}, ensurePaintContoursReady() {},
    ensureCountryLabelsReadyForExport() {}, ensureBathymetryReadyForExport() {},
    ...overrides,
  });
  return { state, runtime };
}

test("switching visible divisions invalidates baked annotations even without changing the document", async () => {
  const { state, runtime } = createHarness({ renderExportPassesToCanvas: () => ({}) });
  state.divisions = [{ id: "one", nationTag: "GER" }, { id: "two", nationTag: "FRA" }];
  state.divisionEditor = { active: true, mapFilter: "GER", selectedIds: [] };
  const first = await runtime.bakeLayer("text");
  assert.strictEqual(await runtime.bakeLayer("text"), first);
  state.divisionEditor.mapFilter = "FRA";
  const next = await runtime.bakeLayer("text");
  assert.notStrictEqual(next, first);
  state.divisionEditor.active = false;
  assert.notStrictEqual(await runtime.bakeLayer("text"), next);
});

test("changing strategic annotation visibility invalidates a baked SVG layer", async () => {
  const { state, runtime } = createHarness({ renderExportPassesToCanvas: () => ({}) });
  const ui = { textVisibility: { "svg-annotations": true } };
  const first = await runtime.bakeLayer("text", ui);
  assert.strictEqual(await runtime.bakeLayer("text", ui), first);
  state.annotationView = { showUnitCounters: false };
  assert.notStrictEqual(await runtime.bakeLayer("text", ui), first);
});

test("failed bake preserves the last successful artifact and cache and permits a later bake", async () => {
  let fail = false;
  const { state, runtime } = createHarness({
    renderExportPassesToCanvas: () => {
      if (fail) throw new Error("render failed");
      return {};
    },
  });
  const first = await runtime.bakeLayer("line");
  const previousArtifacts = structuredClone(state.exportWorkbenchUi.bakeArtifacts);
  state.renderPassCache.signatures.borders = "second";
  fail = true;
  await assert.rejects(runtime.bakeLayer("line"), /render failed/);
  assert.deepEqual(state.exportWorkbenchUi.bakeArtifacts, previousArtifacts);
  state.renderPassCache.signatures.borders = "first";
  assert.strictEqual(await runtime.bakeLayer("line"), first);
  state.renderPassCache.signatures.borders = "second";
  fail = false;
  assert.notStrictEqual(await runtime.bakeLayer("line"), first);
});

class SvgNode extends Node {
  cloneNode(deep) {
    const clone = new SvgNode(this.tagName, this.ownerDocument);
    clone.id = this.id;
    clone.className = this.className;
    clone.attributes = new Map(this.attributes);
    clone.dataset = { ...this.dataset };
    clone.style = { ...this.style };
    if (deep) clone.append(...this.children.map(child => child.cloneNode(true)));
    return clone;
  }
}

function strategicSvg() {
  const svg = new SvgNode("svg");
  const add = (parent, className, id, tag = "g") => {
    const child = new SvgNode(tag);
    child.className = className;
    child.id = id;
    parent.append(child);
    return child;
  };
  const viewport = add(svg, "viewport-layer", "viewport");
  const divLayer = add(viewport, "division-layer", "divisions");
  const stack = add(divLayer, "division-marker", "division-stack");
  stack.dataset.divisionCount = "5";
  add(stack, "division-name", "division-label", "text");
  add(stack, "division-highlight", "division-highlight", "path");
  add(stack, "division-caption", "selection-caption", "text");
  add(divLayer, "division-move-preview", "movement-preview");
  const hover = add(divLayer, "division-hover", "division-hover");
  hover.dataset.divisionTransient = "";
  const command = add(divLayer, "division-hq-marker", "command-summary");
  command.dataset.divisionCount = "8";
  command.dataset.forceRole = "command-rollup";
  const flag = add(divLayer, "division-hq-marker", "standalone-flag");
  flag.dataset.forceRole = "placed-hq";
  flag.setAttribute("aria-hidden", "true");
  const concealed = add(divLayer, "", "hidden-wrapper");
  concealed.style.visibility = "hidden";
  add(concealed, "division-marker", "hidden-marker");
  add(divLayer, "division-hq-marker", "hidden-command").setAttribute("opacity", "0");
  const lineLayer = add(viewport, "operational-lines-layer", "line-layer");
  const line = add(lineLayer, "operational-line", "line");
  add(line, "operational-line-hit", "line-hit");
  add(line, "operational-line-label", "line-label");
  const graphicLayer = add(viewport, "operation-graphics-layer", "graphic-layer");
  const graphic = add(graphicLayer, "operation-graphic", "graphic");
  add(graphic, "operation-graphic-highlight", "graphic-highlight").dataset.strategicTransient = "";
  const editorLayer = add(viewport, "operation-graphics-editor-layer", "editor-layer");
  add(editorLayer, "operation-graphic", "drawing-control");
  const counters = add(viewport, "unit-counters-layer", "counter-layer");
  add(counters, "unit-counter", "visible-counter");
  add(counters, "unit-counter", "hidden-counter").setAttribute("display", "none");
  add(counters, "unit-counter", "placement-ghost").dataset.strategicTransient = "";
  add(svg, "strategic-overlay-defs", "shared-defs", "defs");
  return { svg, lineLayer, counters };
}

test("strategic export summary counts drawn cards and independent flags once", () => {
  const { svg, lineLayer, counters } = strategicSvg();
  const initial = getExportAnnotationCountSummary(svg);
  assert.deepEqual(initial.counts, {
    "operational-lines": 1, "operation-graphics": 1, "unit-counters": 1, divisions: 1, headquarters: 2,
  });
  assert.equal(initial.count, 6);
  assert.match(initial.summary, /Division markers: 1.*Command markers: 2/);
  lineLayer.setAttribute("display", "none");
  counters.classList.add("hidden");
  const hidden = getExportAnnotationCountSummary(svg);
  assert.equal(hidden.count, 4);
  assert.equal(hidden.counts["operational-lines"], 0);
  assert.equal(hidden.counts["unit-counters"], 0);
});

test("annotation preview and composite export keep finished marks and omit edit-only SVG", async (context) => {
  const { svg, lineLayer } = strategicSvg();
  lineLayer.setAttribute("display", "none");
  const shown = [];
  for (const [name, value] of Object.entries({
    XMLSerializer: class {
      serializeToString(root) {
        shown.push(root.querySelectorAll("*").map(node => node.id));
        return "<svg xmlns='http://www.w3.org/2000/svg'/>";
      }
    },
    Image: class { set src(_) { queueMicrotask(() => this.onload()); } },
  })) {
    const previous = Object.getOwnPropertyDescriptor(globalThis, name);
    Object.defineProperty(globalThis, name, { value, configurable: true });
    context.after(() => previous ? Object.defineProperty(globalThis, name, previous) : delete globalThis[name]);
  }
  const makeCanvas = () => ({ width: 200, height: 100, getContext: () => ({ drawImage() {} }) });
  const ratios = [];
  const { runtime } = createHarness({
    document: { getElementById: () => svg, createElement: makeCanvas },
    getExportFrame: () => null,
    renderExportPassesToCanvas: (_passes, options) => {
      ratios.push(options?.pixelRatio);
      return makeCanvas();
    },
  });
  const ui = { textVisibility: { "svg-annotations": true } };
  await runtime.buildSingleExportSourceCanvas(ui, "svg-annotations");
  await runtime.bakeLayer("text", ui);
  const composite = await runtime.buildCompositeExportCanvas(ui, 2);
  assert.deepEqual([composite.width, composite.height], [400, 200]);
  assert.equal(ratios.at(-1), 2);
  assert.equal(shown.length, 3);
  for (const ids of shown) {
    for (const id of ["shared-defs", "division-stack", "division-label", "command-summary", "standalone-flag", "graphic", "visible-counter"]) {
      assert.ok(ids.includes(id), `${id} belongs in the export`);
    }
    for (const id of ["line-layer", "hidden-marker", "hidden-command", "hidden-counter", "editor-layer", "graphic-highlight",
      "movement-preview", "division-highlight", "selection-caption", "division-hover", "placement-ghost"]) {
      assert.ok(!ids.includes(id), `${id} must be excluded from the export`);
    }
  }
  assert.ok(svg.querySelector("#editor-layer"));
  assert.ok(svg.querySelector("#graphic-highlight"));
});
