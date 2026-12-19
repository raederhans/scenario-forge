import assert from "node:assert/strict";
import { createRequire } from "node:module";
import test from "node:test";
import { getEffectiveCountryMembership, getEffectiveCountryMembershipRevision } from "../js/core/effective_country_membership.js";
import { buildPaintContourGraph } from "../js/core/renderer/paint_contour_graph.js";
import { createSelectionBoundaryIndex } from "../js/core/renderer/selection_boundary.js";
import { createSelectionOverlayOwner } from "../js/core/renderer/selection_overlay_owner.js";
import { harness } from "./helpers/toolbar_document_fixture.mjs";

const d3 = createRequire(import.meta.url)("../vendor/d3.v7.min.js");
const parcel = (id, x) => ({ id, type: "Feature", geometry: { type: "Polygon", coordinates: [
  [[x, 0], [x + 1, 0], [x + 1, 1], [x, 1], [x, 0]],
] } });

function makeOverlayGroup(ctx) {
  const { add } = harness(ctx);
  const group = add("g");
  group.querySelectorAll = () => group.children.slice();
  group.insertBefore = node => { node.parentNode = group; return group.appendChild(node); };
  group.removeChild = node => node.remove();
  return group;
}

for (const mode of ["inspector group", "large selection"]) {
  test(`${mode} projects one boundary for both strokes and follows projection changes`, ctx => {
    const group = makeOverlayGroup(ctx);
    const svgGroup = d3.select(group);
    const features = Array.from({ length: 51 }, (_, i) => parcel(String(i), i));
    const ids = features.map(f => f.id);
    const landIndex = new Map(features.map(f => [f.id, f]));
    const boundary = { type: "MultiLineString", coordinates: [[[0, 0], [51, 0], [51, 1]]] };
    let revision = 0, scale = 1, projected = 0;
    const path = d3.geoPath(d3.geoTransform({
      point(x, y) { projected++; this.stream.point(x * scale, y * scale); },
    }));
    const owner = createSelectionOverlayOwner({
      getOverlayProjectionSignature: () => scale, getTopologyRevision: () => 1,
      getSelectionBoundaryRevision: () => revision, getSelectionBoundary: () => revision ? boundary : null,
      getDevSelectionIds: () => ids, getInspectorSelection: () => ({ featureIds: ids, groupMode: true }),
      getLandFeatures: () => features, getLandIndex: () => landIndex, getFeatureId: f => f.id,
      getTopojson: () => null, getRuntimeTopology: () => null,
      getDevGroup: () => svgGroup, getInspectorGroup: () => svgGroup, getPath: () => path,
      isDevDirty: () => false, isInspectorDirty: () => false, markDevClean() {}, markInspectorClean() {},
    });
    const draw = mode === "inspector group" ? owner.renderInspectorHighlightOverlayIfNeeded
      : owner.renderDevSelectionOverlayIfNeeded;
    draw();
    assert.equal(group.children.length, mode === "inspector group" ? features.length : 1);
    revision++;
    for (scale of [1, 3]) {
      projected = 0;
      draw();
      const expected = d3.geoPath(d3.geoIdentity().scale(scale))(boundary);
      assert.deepEqual(group.children.map(node => node.getAttribute("d")), [expected, expected]);
      assert.notEqual(group.children[0].getAttribute("stroke"), group.children[1].getAttribute("stroke"));
      assert.equal(projected, boundary.coordinates[0].length);
    }
  });
}

test("a membership change redraws a fixed selection, and shell-only territory draws no path", ctx => {
  const group = makeOverlayGroup(ctx);
  const svgGroup = d3.select(group), path = d3.geoPath();
  const features = [parcel("home", 0), parcel("island", 5), parcel("AAA_FB_1", 1)];
  const landIndex = new Map(features.map(item => [item.id, item]));
  const boundary = createSelectionBoundaryIndex(buildPaintContourGraph(features));
  const state = {
    activeScenarioId: "scenario", landIndex, colorRevision: 0,
    scenarioBaselineOwnersByFeatureId: { home: "AAA", island: "BBB", AAA_FB_1: "AAA" },
    sovereignBaseColors: { AAA: "#aa0000", BBB: "#0000bb" },
    scenarioCountriesByTag: { AAA: {}, BBB: {} }, visualOverrides: {},
  };
  const owner = createSelectionOverlayOwner({
    getOverlayProjectionSignature: () => "", getTopologyRevision: () => 1, getSelectionBoundaryRevision: () => 1,
    getInspectorSelection: () => ({ countryCode: "AAA" }),
    getLandFeatures: () => features, getLandIndex: () => landIndex, getFeatureId: item => item.id,
    getCountryMembership: code => getEffectiveCountryMembership(state, code),
    getCountryMembershipRevision: () => getEffectiveCountryMembershipRevision(state),
    getSelectionBoundary: (ids, options) => boundary.getBoundaryLines(ids, options),
    getInspectorGroup: () => svgGroup, getPath: () => path, isInspectorDirty: () => false, markInspectorClean() {},
  });
  const draw = () => owner.renderInspectorHighlightOverlayIfNeeded();
  draw();
  assert.equal(group.children.length, 2);
  const outline = group.children[1];
  const home = ["home", "AAA_FB_1"], expanded = [...home, "island"];
  const expectOutline = ids => {
    const expected = path(boundary.getBoundaryLines(new Set(ids)));
    assert.deepEqual(outline.getAttribute("d").split("M").sort(), expected.split("M").sort());
  };
  expectOutline(home);
  state.visualOverrides.island = "#aa0000";
  state.colorRevision++;
  draw();
  expectOutline(expanded);
  state.sovereignBaseColors = { AAA: "#aaaa00", BBB: "#0000bb" };
  draw();
  expectOutline(home);
  state.sovereignBaseColors = { AAA: "#aa0000", BBB: "#0000bb" };
  draw();
  expectOutline(expanded);
  state.scenarioCountriesByTag = { BBB: {} };
  draw();
  expectOutline(home);
  state.scenarioBaselineOwnersByFeatureId = { ...state.scenarioBaselineOwnersByFeatureId, island: "AAA" };
  state.visualOverrides = {};
  draw();
  expectOutline(expanded);
  state.scenarioBaselineOwnersByFeatureId = { ...state.scenarioBaselineOwnersByFeatureId, island: "BBB" };
  draw();
  expectOutline(home);
  state.visualOverrides = { home: "#0000bb" };
  draw();
  assert.equal(group.children.length, 0);
  assert.equal(group.getAttribute("aria-hidden"), "true");
});

test("a territory transfer previews only changed parcels and clears back to the normal selection", ctx => {
  const group = makeOverlayGroup(ctx);
  const svgGroup = d3.select(group);
  const features = [parcel("west", 0), parcel("east", 1), parcel("unchanged", 5)];
  const ids = Object.freeze(features.map(feature => feature.id));
  const changedIds = Object.freeze(ids.slice(0, 2));
  const landIndex = new Map(features.map(item => [item.id, item]));
  const boundary = createSelectionBoundaryIndex(buildPaintContourGraph(features));
  let path = d3.geoPath();
  let contourRevision = 0;
  let preview = null;
  const owner = createSelectionOverlayOwner({
    getOverlayProjectionSignature: () => "", getTopologyRevision: () => 1,
    getDevSelectionIds: () => ids, getTerritoryPreview: () => preview,
    getLandFeatures: () => features, getLandIndex: () => landIndex, getFeatureId: item => item.id,
    getTopojson: () => null, getRuntimeTopology: () => null,
    getDevGroup: () => svgGroup, getPath: () => path,
    getSelectionBoundaryRevision: () => contourRevision,
    getSelectionBoundary: selectedIds => contourRevision ? boundary.getBoundaryLines(selectedIds) : null,
    isDevDirty: () => false, markDevClean() {},
  });
  const draw = () => owner.renderDevSelectionOverlayIfNeeded();
  const previewPart = part => group.children.find(node => node.getAttribute("class")?.includes("territory-preview-" + part));
  const changedArea = { type: "FeatureCollection", features: features.slice(0, 2) };

  draw();
  assert.equal(group.children.length, 3);
  preview = { color: "#884400", featureIds: changedIds };
  draw();
  const fill = previewPart("fill");
  assert.equal(group.children.length, 1);
  assert.equal(fill.getAttribute("d"), path(changedArea));
  assert.equal(fill.getAttribute("fill"), "#884400");
  assert.equal(fill.getAttribute("stroke"), "none");
  assert.equal(previewPart("outline"), undefined);

  // The outer contour arrives after the fill, without adding parcel seams.
  contourRevision++;
  draw();
  const edge = boundary.getBoundaryLines(new Set(changedIds));
  for (const part of ["outline", "halo"]) assert.equal(previewPart(part).getAttribute("d"), path(edge));
  assert.equal(previewPart("outline").getAttribute("fill"), "none");
  assert.ok(!edge.coordinates.some(line => line.every(([lon]) => lon === 1)));

  preview = { color: "#227744", featureIds: changedIds };
  draw();
  assert.equal(previewPart("fill"), fill);
  assert.equal(fill.getAttribute("fill"), "#227744");
  const fullPreview = preview;
  preview = { ...fullPreview, focus: { kind: "change", featureIds: ["west"] } };
  draw();
  assert.equal(previewPart("fill").getAttribute("d"), path(features[0]));
  assert.equal(previewPart("fill").getAttribute("fill"), "#227744");
  preview = { ...fullPreview, focus: { kind: "unchanged", featureIds: ["unchanged"] } };
  draw();
  assert.equal(previewPart("fill"), undefined);
  assert.equal(group.children.length, 1);
  assert.equal(group.children[0].getAttribute("d"), path(features[2]));
  assert.equal(group.children[0].getAttribute("fill"), "rgba(14, 165, 233, 0.14)");
  preview = fullPreview;
  draw();
  const restoredFill = previewPart("fill");
  assert.equal(restoredFill.getAttribute("d"), path(changedArea));
  path = d3.geoPath(d3.geoIdentity().scale(4));
  draw();
  assert.equal(restoredFill.getAttribute("d"), path(changedArea));
  assert.equal(previewPart("outline").getAttribute("d"), path(edge));

  preview = null;
  draw();
  assert.equal(group.children.length, 3);
  assert.deepEqual(group.children.map(node => node.getAttribute("d")), features.map(path));
  assert.ok(group.children.every(node => node.getAttribute("fill") === "rgba(14, 165, 233, 0.14)"));
});

test("alternating countries reuse paths until membership, camera or geometry changes", ctx => {
  const group = makeOverlayGroup(ctx), svgGroup = d3.select(group);
  let code = "A", projections = 0, scale = 1, revision = 0, members = 0;
  const path = () => "M" + (++projections) + ",0L1,1";
  const owner = createSelectionOverlayOwner({
    getOverlayProjectionSignature: () => scale, getTopologyRevision: () => 1,
    getSelectionBoundaryRevision: () => revision, getSelectionBoundary: () => ({}),
    getInspectorSelection: () => ({ countryCode: code }),
    getCountryMembership: id => ({ memberIds: [id], outlineIds: [id] }),
    getCountryMembershipRevision: () => members,
    getLandFeatures: () => [], getLandIndex: () => new Map(), getFeatureId: f => f.id,
    getInspectorGroup: () => svgGroup, getPath: () => path,
    isInspectorDirty: () => false, markInspectorClean() {},
  });
  const draw = id => {
    code = id;
    owner.renderInspectorHighlightOverlayIfNeeded();
    return group.children[0].getAttribute("d");
  };
  const first = draw("A");
  assert.notEqual(draw("B"), first);
  assert.equal(draw("A"), first);
  assert.equal(projections, 2);
  members++; draw("A");
  scale++; draw("A");
  revision++; draw("A");
  assert.equal(projections, 5);
  for (const id of "BCDEFGHI") draw(id);
  draw("A");
  assert.equal(projections, 14);
});
