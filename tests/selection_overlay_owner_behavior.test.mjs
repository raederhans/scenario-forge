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

test("a membership change redraws a fixed selection, and shell-only territory draws no path", ctx => {
  const { add } = harness(ctx);
  const group = add("g");
  group.querySelectorAll = () => group.children.slice();
  group.insertBefore = node => { node.parentNode = group; return group.appendChild(node); };
  group.removeChild = node => node.remove();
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
