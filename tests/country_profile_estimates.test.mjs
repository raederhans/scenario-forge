import assert from "node:assert/strict";
import test from "node:test";

import {
  collectTerritoryTransfers, createWeightReader, estimateTerritoryFigures,
} from "../js/core/country_profile_estimates.js";

const profiles = {
  AAA: { population: 100, economy: { gdp: 20, civilian_factories: 3, military_factories: 1 } },
  BBB: { population: 400, economy: { gdp: 8 } },
  CCC: { population: 50 },
};
const opening = { a1: "AAA", a2: "AAA", b1: "BBB", b2: "BBB", c1: "CCC", x1: "XXX" };
const weights = {
  population: { a1: 1, a2: 3, c1: 5, x1: 9 },
  civilian_factories: { a1: 1, a2: 1 },
  military_factories: { a2: 1 },
};

const round = (figures) => Object.fromEntries(Object.entries(figures)
  .map(([key, value]) => [key, value === null ? null : Math.round(value * 1e6) / 1e6]));

function estimate(code, { gained = [], lost = [] }) {
  const result = estimateTerritoryFigures({
    profiles,
    code,
    gained,
    lost,
    getOpeningOwner: (id) => opening[id],
    getOpeningMembers: (owner) => Object.keys(opening).filter((id) => opening[id] === owner),
    getWeight: createWeightReader(weights),
  });
  return { ...result, figures: round(result.figures) };
}

test("unchanged territory keeps the opening figures", () => {
  const { figures, partial, changed } = estimate("AAA", {});
  assert.equal(changed, false);
  assert.deepEqual(figures, { population: 100, gdp: 20, civilian_factories: 3, military_factories: 1 });
  assert.deepEqual(partial, []);
});

test("a ceded parcel carries its weighted share of the original owner's figures", () => {
  const loser = estimate("AAA", { lost: ["a1"] });
  assert.equal(loser.changed, true);
  // 人口、GDP 按人口权重 1/4；民用工厂按民用权重 1/2；a1 没有军工，军厂不动。
  assert.deepEqual(loser.figures, { population: 75, gdp: 15, civilian_factories: 1.5, military_factories: 1 });

  const gainer = estimate("CCC", { gained: ["a1"] });
  assert.equal(gainer.figures.population, 75);
  assert.equal(gainer.figures.gdp, 5);
  // CCC 开局没有 GDP，只有接手的地块有，所以标为部分估算。
  assert.deepEqual(gainer.partial, ["gdp", "civilian_factories", "military_factories"]);
});

test("owners whose parcels carry no weight split by parcel count", () => {
  assert.equal(estimate("CCC", { gained: ["b1"] }).figures.population, 250);
});

test("parcels from an owner without a profile are flagged as partial", () => {
  const { figures, partial } = estimate("AAA", { gained: ["x1"] });
  assert.equal(figures.population, 100);
  assert.deepEqual(partial, ["population", "gdp", "civilian_factories", "military_factories"]);
});

test("only painted parcels whose map identity changed count as transfers", () => {
  const state = {
    activeScenarioId: "demo",
    scenarioBaselineOwnersByFeatureId: { a1: "AAA", a2: "AAA", c1: "CCC" },
    visualOverrides: { a1: "#111111", a2: "#222222", c1: "#333333" },
    landIndex: new Map(),
    resolveBorderIdentityFn: (id) => ({ a1: "CCC", a2: "AAA", c1: "color:#333333" })[id],
  };
  assert.deepEqual(collectTerritoryTransfers(state, "AAA"), { gained: [], lost: ["a1"] });
  assert.deepEqual(collectTerritoryTransfers(state, "CCC"), { gained: ["a1"], lost: ["c1"] });
});

test("shell fragments neither transfer nor dilute the owner's shares", () => {
  const state = {
    activeScenarioId: "demo",
    scenarioBaselineOwnersByFeatureId: { a1: "AAA", a2: "AAA", AAA_FB_1: "AAA" },
    visualOverrides: { a1: "#111111", a2: "#111111", AAA_FB_1: "#111111" },
    landIndex: new Map(),
    resolveBorderIdentityFn: () => "CCC",
  };
  const { gained, lost } = collectTerritoryTransfers(state, "AAA");
  assert.deepEqual(lost, ["a1", "a2"]);
  const result = estimateTerritoryFigures({
    profiles,
    code: "AAA",
    gained,
    lost,
    getOpeningOwner: (id) => state.scenarioBaselineOwnersByFeatureId[id],
    // 外壳在分母之外：转出全部成员地块后余额为零。
    getOpeningMembers: () => ["a1", "a2"],
    getWeight: createWeightReader({ population: { a1: 1, a2: 3, AAA_FB_1: 10 } }),
  });
  assert.deepEqual(round(result.figures), { population: 0, gdp: 0, civilian_factories: 0, military_factories: 0 });
});
