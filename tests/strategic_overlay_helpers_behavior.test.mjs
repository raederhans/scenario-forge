import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";
import { createStrategicOverlayHelpersOwner } from "../js/core/renderer/strategic_overlay_helpers.js";
import { getOperationGraphicLabelAnchor } from "../js/core/renderer/operation_graphic_geometry.js";

class SvgNode {
  constructor(tagName, ownerDocument) {
    Object.assign(this, { tagName, ownerDocument, namespaceURI: "http://www.w3.org/2000/svg", parentNode: null, children: [], attributes: new Map() });
  }
  set textContent(value) {
    for (const child of [...this.children]) this.removeChild(child);
    this.text = value;
  }
  removeAttribute(key) { this.attributes.delete(key); }
  addEventListener() {}
  removeEventListener() {}
  setAttribute(key, value) { this.attributes.set(key, String(value)); }
  getAttribute(key) { return this.attributes.get(key) ?? null; }
  appendChild(child) { return this.insertBefore(child, null); }
  insertBefore(child, next) {
    if (child.parentNode) child.parentNode.removeChild(child);
    const index = next ? this.children.indexOf(next) : this.children.length;
    this.children.splice(index, 0, child); child.parentNode = this; return child;
  }
  removeChild(child) { this.children.splice(this.children.indexOf(child), 1); child.parentNode = null; }
  querySelectorAll(selector) {
    const [tag, cls] = selector.split(".");
    return this.children.flatMap((child) => [
      ...(child.tagName === tag && (!cls || child.getAttribute("class")?.split(" ").includes(cls)) ? [child] : []),
      ...child.querySelectorAll(selector),
    ]);
  }
  querySelector(selector) { return this.querySelectorAll(selector)[0] || null; }
}

function renderLabels(t) {
  const context = vm.createContext({});
  vm.runInContext(readFileSync(new URL("../vendor/d3.v7.min.js", import.meta.url), "utf8"), context);
  const previous = Object.getOwnPropertyDescriptor(globalThis, "d3");
  Object.defineProperty(globalThis, "d3", { configurable: true, value: context.d3 });
  t.after(() => previous ? Object.defineProperty(globalThis, "d3", previous) : delete globalThis.d3);
  const document = { createElementNS: (_ns, tag) => new SvgNode(tag, document) };
  const lines = new SvgNode("g", document);
  const graphics = new SvgNode("g", document);
  const line = { id: "a b", points: [[30, 0], [0, 0]], label: "East", labelSize: 14, labelOnPath: true };
  const uLine = { ...line, id: 'a"b', points: [[2, 0], [8, 10], [0, 10], [6, 0]] };
  const state = {
    operationalLines: [line, uLine],
    operationGraphics: [line],
  };
  const owner = createStrategicOverlayHelpersOwner({
    state,
    groupGetters: {
      getOperationalLinesGroup: () => context.d3.select(lines),
      getOperationGraphicsGroup: () => context.d3.select(graphics),
    },
    helpers: {
      ensureOperationalLineEditorState() {},
      getOperationalLinePreset: () => ({ width: 2, curved: false }),
      getOperationGraphicPreset: () => ({ width: 2, curved: false }),
      projectOperationSegments: points => [points],
      getOperationGraphicLabelAnchor,
    },
  });
  owner.renderOperationalLinesOverlay();
  return { lines, graphics, owner, state, uLine };
}

test("operation labels follow readable open paths", t => {
  const { lines } = renderLabels(t);
  assert.equal(lines.children[0].querySelector("path.operation-label-path").getAttribute("d"), "M0,0L30,0");
  assert.equal(lines.children[1].querySelector("path.operation-label-path").getAttribute("d"), "M6,0L0,10L8,10L2,0");
});

test("overlong operation labels fall back to the anchor", t => {
  const { lines, owner, uLine } = renderLabels(t);
  lines.children[1].querySelector("text").getComputedTextLength = () => 100;
  lines.children[1].querySelector("path.operation-label-path").getTotalLength = () => 35;
  uLine.label = "Too long for the path";
  owner.renderOperationalLinesOverlay();
  assert.equal(lines.children[1].querySelector("textPath"), null);
  assert.equal(lines.children[1].querySelector("text").text, uLine.label);
  assert.equal(lines.children[1].querySelector("g").getAttribute("transform"), "translate(4,1)");
});

test("line and graphic labels keep their screen metrics and reconsider path fit after zoom", t => {
  const { lines, graphics, state, owner } = renderLabels(t);
  owner.renderOperationGraphicsOverlay();
  for (const root of [lines, graphics]) {
    const text = root.querySelector("text");
    text.getComputedTextLength = () => Number(text.getAttribute("font-size")) * 4;
    text.getBBox = () => ({ width: text.getComputedTextLength(), height: Number(text.getAttribute("font-size")) });
    root.querySelector("path.operation-label-path").getTotalLength = () => 30;
  }
  state.operationalLines[0].label = "West";
  for (const zoom of [1, 4]) {
    state.zoomTransform = { k: zoom };
    owner.renderOperationalLinesOverlay();
    owner.renderOperationGraphicsOverlay();
    for (const root of [lines, graphics]) {
      const text = root.querySelector("text");
      assert.equal(Number(text.getAttribute("font-size")) * zoom, 14);
      assert.equal(!!text.querySelector("textPath"), zoom === 4);
      if (zoom === 4) {
        assert.equal(Number(text.getAttribute("dy")) * zoom, 3);
        assert.equal(Number(text.getAttribute("stroke-width")) * zoom, 1);
      }
    }
  }
  state.operationalLines[0].labelOnPath = false;
  for (const zoom of [1, 4]) {
    state.zoomTransform = { k: zoom };
    owner.renderOperationalLinesOverlay();
    owner.renderOperationGraphicsOverlay();
    for (const root of [lines, graphics]) {
      const plate = root.querySelector("rect");
      assert.equal(Number(plate.getAttribute("width")) * zoom, root === lines ? 68 : 66);
      assert.equal(Number(plate.getAttribute("height")) * zoom, 20);
      assert.equal(Number(plate.getAttribute("rx")) * zoom, 2);
      assert.equal(Number(plate.getAttribute("stroke-width")) * zoom, 0.8);
      assert.equal(root.children[0].querySelector("g").getAttribute("transform"), `translate(15,${-9 / zoom})`);
    }
  }
});
