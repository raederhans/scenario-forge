import assert from "node:assert/strict";
import test from "node:test";
import { applyStationChanges, changeDivisions } from "../js/core/divisions/model.js";
import { planFrontDeployment } from "../js/core/divisions/orders.js";

const main = [[0, 0], [20, 0]];
const tiny = [[30, 0], [30.0025, 0]];
const blocked = [[40, 0], [41, 0]];
const line = {
  id: "front", kind: "frontline", points: main, additionalPaths: [tiny, blocked],
  divisionSections: [{ id: "west", label: "West" }, { id: "pass", label: "Pass" }, { id: "river", label: "River" }],
};
const station = lon => ({ lon, lat: 0, featureId: "base" });
const unit = (id, fields) => ({
  id, nationTag: "AAA", label: id, hqId: "", frontId: "front", frontSectionId: "", anchor: station(48), ...fields,
});
const landAt = ([lon]) => lon < 22 ? "plains" : lon < 31 ? "mountain" : "";
test("a visitor must choose a valid side on a traced border and home divisions keep their own side", () => {
  const state = { operationalLines: [{ ...line, borderTags: ["AAA", "BBB"] }], headquarters: [],
    divisions: [unit("visitor", { nationTag: "CCC" }), unit("local")],
    resolveBorderIdentityFn: id => id === "north" ? "AAA" : "BBB" };
  const land = ([, lat]) => lat > 0 ? "north" : "south";
  assert.equal(planFrontDeployment(state, "front", "CCC", land), null);
  assert.equal(planFrontDeployment(state, "front", "CCC", land, { side: "CCC" }), null);
  for (const [nation, side, expected] of [["CCC", "AAA", "north"], ["CCC", "BBB", "south"], ["AAA", "BBB", "north"]]) {
    const plan = planFrontDeployment(state, "front", nation, land, { side });
    assert.equal(plan.placed.length, 1);
    assert.equal(plan.placed[0].anchor.featureId, expected);
  }
});
const fixture = () => ({
  operationalLines: [line], headquarters: [], divisions: [
    unit("on-front"), unit("mobile", { frontSectionId: "pass" }), unit("pinned", { frontSectionId: "pass", pinned: true }),
    unit("no-land", { frontSectionId: "river" }), unit("foreign", { nationTag: "BBB" }), unit("rear", { frontId: "" }),
  ],
});

test("assigning a responsibility sector leaves the division at its current station", () => {
  const state = fixture();
  const changed = changeDivisions(state, ["rear"], { frontId: "front", frontSectionId: "pass" });
  const rear = changed.divisions.at(-1);
  assert.deepEqual(rear.anchor, state.divisions.at(-1).anchor);
  assert.equal(rear.frontId, "front");
  assert.equal(rear.frontSectionId, "pass");
  const detached = changeDivisions({ ...state, ...changed }, ["rear"], { frontId: "" }).divisions.at(-1);
  assert.equal(detached.frontId, "");
  assert.ok(!detached.frontSectionId);
  assert.deepEqual(detached.anchor, rear.anchor);
});

test("selected deployment samples a tiny sector, reports skipped and pinned units, and leaves every other unit unchanged", () => {
  const state = fixture();
  const selectedIds = ["mobile", "pinned", "no-land", "foreign", "rear"];
  const plan = planFrontDeployment(state, "front", "AAA", landAt, { selectedIds });
  assert.equal(plan.requestedCount, 3);
  assert.deepEqual(plan.lockedIds, ["pinned"]);
  assert.deepEqual(plan.skippedIds, ["no-land"]);
  assert.equal(plan.stationCount, 1);
  const [placed] = plan.placed;
  assert.equal(plan.placed.length, 1);
  assert.equal(placed.sectionId, "pass");
  assert.equal(placed.anchor.featureId, "mountain");
  assert.ok(placed.anchor.lon > 30 && placed.anchor.lon < 30.0025);
  assert.equal(plan.sections.find(row => row.id === "river").available, 0);
  const applied = applyStationChanges(state.divisions, plan.moves);
  assert.deepEqual(applied.divisions[1].anchor, placed.anchor);
  state.divisions.forEach((row, i) => { if (row.id !== "mobile") assert.strictEqual(applied.divisions[i], row); });
  assert.deepEqual(applyStationChanges(applied.divisions, plan.moves), {});
  assert.equal(planFrontDeployment(state, "front", "AAA", landAt, { selectedIds: [] }).requestedCount, 0);
});

test("sector redeployment targets only assigned members of that sector, and whole front preserves responsibilities", () => {
  const state = fixture();
  const probes = [];
  const sector = planFrontDeployment(state, "front", "AAA", point => {
    probes.push(point);
    return landAt(point);
  }, { sectionId: "pass" });
  assert.equal(sector.requestedCount, 2);
  assert.deepEqual([...sector.moves.keys()], ["mobile"]);
  assert.ok(probes.every(([lon]) => lon > 30 && lon < 30.0025));
  const whole = planFrontDeployment(state, "front", "AAA", landAt);
  assert.equal(whole.requestedCount, 4);
  assert.deepEqual(whole.placed.map(({ unitId, sectionId }) => [unitId, sectionId]), [["on-front", "west"], ["mobile", "pass"]]);
  assert.deepEqual(whole.skippedIds, ["no-land"]);
});

test("a small land edge inside a long unusable sector still yields a station and divisions can stack there", () => {
  const state = { headquarters: [], operationalLines: [{ ...line, points: [[0, 0], [99.9999, 0], [100, 0]], additionalPaths: [] }],
    divisions: [unit("a"), unit("b"), unit("c")] };
  const plan = planFrontDeployment(state, "front", "AAA", ([lon]) => lon > 99.9999 ? "small-peninsula" : "");
  assert.equal(plan.placed.length, 3);
  assert.equal(plan.stationCount, 1);
  assert.deepEqual(plan.skippedIds, []);
  assert.ok(plan.placed.every(position => position.anchor.featureId === "small-peninsula"));
});
