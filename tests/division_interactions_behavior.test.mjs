import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import {
  commandLevel, divisionDragIds, divisionMarkerUnit, layoutCommandMarkers, layoutDivisionMarkers, queryDivisionSelection,
} from "../js/core/divisions/markers.js";
import { planDivisionMove, snapNearby } from "../js/core/divisions/movement.js";
import { applyStationChanges } from "../js/core/divisions/model.js";
import { createSelectionMarqueeOwner } from "../js/core/renderer/selection_marquee_owner.js";

const point = (lon, lat = 20, featureId = "land") => ({ lon, lat, featureId });
const unit = (id, anchor, hqId = "", nationTag = "AA") => ({ id, label: id, anchor, hqId, nationTag });
const identity = p => p;

test("a low-zoom cluster exposes two stations but cycles only a true stack", () => {
  const { divisions } = JSON.parse(readFileSync(new URL("../data/operational_presets/divisions/hoi4_1939.json", import.meta.url)));
  const units = divisions.filter(row => row.nationTag === "FRA"
    && row.anchor?.featureId === "FR_ARR_06002__SPLIT_REST__SPLIT_NICE");
  const project = ([lon, lat]) => [(lon - 7) * 20 + 100, (44 - lat) * 20 + 100];
  const layout = k => layoutDivisionMarkers(units, project, { width: 1200, height: 1200, zoom: { k } });
  const [cluster] = layout(1);
  assert.equal(layout(1).length, 1);
  assert.equal(cluster.stationCount, 2);
  assert.equal(cluster.units.length, 3);
  assert.equal(divisionMarkerUnit(cluster, [cluster.unit.id]).id, cluster.unit.id);
  const stack = layout(10).find(marker => marker.units.length === 2);
  const [a, b] = stack.units;
  assert.equal(stack.stationCount, 1);
  assert.equal(divisionMarkerUnit(stack, []).id, a.id);
  assert.equal(divisionMarkerUnit(stack, [a.id]).id, b.id);
  assert.equal(divisionMarkerUnit(stack, [b.id]).id, a.id);
  assert.equal(divisionMarkerUnit(stack, [a.id], true).id, a.id);
});

test("rectangle and lasso query the actual station, including the edge and filtering by country", () => {
  const units = [unit("a", point(10, 10)), unit("b", point(10, 10)), unit("c", point(18, 15)),
    unit("foreign", point(10, 10), "", "BB"), unit("reserve", null)];
  assert.equal(layoutDivisionMarkers(units, identity, { width: 100, height: 100 })[0].stationCount, 3);
  const rect = { type: "rect", points: [[12, 12], [10, 10]] };
  const lasso = { type: "lasso", points: [[5, 5], [15, 5], [15, 15]] };
  assert.deepEqual(queryDivisionSelection(units, identity, rect, "AA"), ["a", "b"]);
  assert.deepEqual(queryDivisionSelection(units, identity, lasso, "AA"), ["a", "b"]);
  assert.deepEqual(queryDivisionSelection(units, identity, lasso, "BB"), ["foreign"]);
  assert.deepEqual(queryDivisionSelection(units, identity, rect, ""), []);
});

test("gather previews the same nearby station for every selected unit and Alt bypasses the snap", () => {
  const units = [unit("a", point(3)), unit("b", point(4)), unit("existing", point(10.03)), unit("farther", point(14)),
    unit("foreign", point(10.001), "", "BB"), unit("opposite shore", point(10.005, 20, "other"))];
  const state = { divisions: units };
  const plan = planDivisionMove(state, ["a", "b"], "AA", point(10));
  assert.equal(plan.invalid, false);
  assert.equal(plan.snapped, true);
  assert.deepEqual([...plan.moves.values()], [point(10.03), point(10.03)]);
  assert.deepEqual(applyStationChanges(units, plan.moves).divisions.slice(0, 2).map(row => row.anchor), [...plan.moves.values()]);
  assert.equal(units[0].anchor.lon, 3);
  assert.deepEqual(snapNearby(state, "AA", point(10), [], true), point(10));
  assert.deepEqual(snapNearby(state, "AA", point(10), ["existing"]), point(10));
  assert.deepEqual(snapNearby(state, "AA", point(12)), point(12));
  assert.deepEqual(snapNearby(state, "AA", point(10, 20, "")), null);
});

test("dragging a selected member splits a true stack while dragging the selected stack moves both", () => {
  const divisions = [unit("a", point(3)), unit("b", point(3))];
  const state = { divisions };
  const makeMarker = selectedIds => layoutDivisionMarkers(divisions, identity, { width: 100, height: 100, selectedIds })[0];
  const member = divisionMarkerUnit(makeMarker(["a"]), ["a"]);
  assert.equal(member.id, "b");
  const ids = [member.id];
  const split = planDivisionMove(state, divisionDragIds(makeMarker(ids), ids), "AA", point(30), { exact: true });
  assert.deepEqual(applyStationChanges(divisions, split.moves).divisions.map(row => row.anchor.lon), [3, 30]);
  const whole = ["a", "b"];
  const gathered = planDivisionMove(state, divisionDragIds(makeMarker(whole), whole), "AA", point(30), { exact: true });
  assert.deepEqual(applyStationChanges(divisions, gathered.moves).divisions.map(row => row.anchor.lon), [30, 30]);
});

test("formation translation uses the dragged unit as reference and keeps adjacent points across the date line", () => {
  const state = { divisions: [unit("a", point(2, 22)), unit("b", point(1, 20))] };
  const first = planDivisionMove(state, ["a", "b"], "AA", point(179.5, 30), {
    exact: true, mode: "translate", originId: "b", landAt: ([lon]) => lon < 0 ? "west" : "east",
  });
  assert.equal(first.invalid, false);
  assert.deepEqual(first.moves.get("b"), point(179.5, 30, "east"));
  assert.deepEqual(first.moves.get("a"), point(-179.5, 32, "west"));
  assert.equal(first.snapped, false);
  const byClick = planDivisionMove(state, ["b", "a"], "AA", point(179.5, 30), {
    exact: true, mode: "translate", landAt: ([lon]) => lon < 0 ? "west" : "east",
  });
  assert.deepEqual(byClick.moves, first.moves);
});

test("a formation with any sea, unplaced, out-of-range or foreign member has no partial move", () => {
  const state = { divisions: [unit("a", point(2, 22)), unit("b", point(1, 20)),
    unit("reserve", null), unit("foreign", point(4), "", "BB")] };
  const opts = { mode: "translate", originId: "b", landAt: ([lon]) => lon < 11 ? "land" : "" };
  for (const [ids, position] of [[["a", "b"], point(10)], [["a", "b"], point(9, 89)],
    [["b", "reserve"], point(8)], [["b", "foreign"], point(8)], [["b", "deleted"], point(8)]]) {
    const plan = planDivisionMove(state, ids, "AA", position, opts);
    assert.equal(plan.invalid, true);
    assert.equal(plan.moves.size, 0);
  }
  assert.equal(planDivisionMove(state, ["b"], "AA", point(11), { landAt: opts.landAt }).invalid, true);
  assert.equal(planDivisionMove(state, ["reserve"], "AA", point(10), { landAt: opts.landAt }).invalid, false);
});

test("command summaries follow rank while real command sites retain their own anchor", () => {
  const state = {
    headquarters: [
      { id: "army", level: "army", nationTag: "AA", anchor: point(40) },
      { id: "corps", level: "corps", nationTag: "AA", parentId: "army" },
    ],
    divisions: [unit("a", point(10), "corps"), unit("b", point(10), "corps"), unit("c", point(30), "army"),
      unit("reserve", null, "army"), unit("independent", point(70))],
  };
  const layout = layoutCommandMarkers(state, identity, { level: "army", showHQ: true, selectedHqId: "army" });
  assert.deepEqual([...layout.represented], ["a", "b", "c"]);
  assert.deepEqual(layout.markers.map(row => [row.hq.id, row.role, row.projected, row.count]), [
    ["army", "aggregate", [10, 20], 3], ["army", "placed-hq", [40, 20], 4],
  ]);
  assert.deepEqual(layout.links.map(row => [row.from, row.to]), [[[40, 20], [10, 20]], [[40, 20], [30, 20]]]);
  const close = layoutCommandMarkers(state, identity, { level: "auto", zoom: { k: 13 }, showHQ: true });
  assert.deepEqual(close.markers.map(row => row.role), ["placed-hq"]);
  assert.deepEqual([...close.represented], []);
  assert.equal(commandLevel("auto", 1), "theater");
  assert.equal(commandLevel("auto", 8), "corps");
  const local = layoutCommandMarkers(state, identity, { level: "army", zoom: { k: 4, x: -100 }, width: 50, height: 100 });
  assert.deepEqual(local.markers.map(row => [row.role, row.projected]), [["aggregate", [30, 20]]]);
});

test("division marquee takes precedence over territory and releases only selected same-country anchors", () => {
  const division = { selectionShape: "rect", nationTag: "AA" };
  const territory = { selectionShape: "lasso" };
  const state = { currentTool: "select", zoomTransform: { x: 10, y: 20, k: 2 }, division };
  const units = [unit("inside", point(6, 6)), unit("other", point(6, 6), "", "BB"), unit("outside", point(20, 20))];
  const additions = [];
  const captures = new Set();
  const node = {
    setPointerCapture: id => captures.add(id), hasPointerCapture: id => captures.has(id), releasePointerCapture: id => captures.delete(id),
  };
  const owner = createSelectionMarqueeOwner({
    state,
    surfaceHost: { getInteractionRect: () => ({ node: () => node }), getMapContainer: () => ({ focus() {} }) },
    getScreenPoint: event => event.point,
    isPointPickActive: () => false,
    getTerritoryInteraction: () => territory,
    getDivisionInteraction: () => state.division,
    query: (shape, context) => {
      assert.equal(context.territory, null);
      assert.equal(context.division, division);
      return queryDivisionSelection(units, identity, shape, context.division.nationTag);
    },
    add: (ids, { subtract }) => additions.push({ ids, subtract }),
    suppressNextClick() {},
  });
  const pointer = (type, point, extra = {}) => ({ type, point, pointerId: 1, button: 0, preventDefault() {}, ...extra });
  assert.equal(owner.down(pointer("pointerdown", [20, 30], { altKey: true })), true);
  assert.equal(owner.end(pointer("pointerup", [40, 50])), true);
  assert.deepEqual(additions, [{ ids: ["inside"], subtract: true }]);
  assert.equal(captures.size, 0);
  owner.down(pointer("pointerdown", [20, 30]));
  state.division = { ...division, nationTag: "BB" };
  owner.end(pointer("pointerup", [40, 50]));
  assert.equal(additions.length, 1);
  assert.equal(captures.size, 0);
});
