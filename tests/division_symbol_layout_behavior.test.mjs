import assert from "node:assert/strict";
import test from "node:test";
import { divisionColor, divisionMarkerUnit, layoutCommandMarkers, layoutDivisionMarkers,
  layoutForceSymbols, queryDivisionSelection, labelGuide, frontLabelOffset } from "../js/core/divisions/markers.js";

function unit(id, lon, lat, nationTag = "GER", label = id) {
  return { id, nationTag, label, anchor: { lon: lon / 4, lat: lat / 4, featureId: id } };
}

function hq(id, lon, lat) {
  return { ...unit(id, lon, lat), level: "army" };
}

function facesDoNotIntersect(rows) {
  for (const [i, a] of rows.entries()) for (const b of rows.slice(i + 1)) {
    assert.ok(Math.abs(a.screenX - b.screenX) >= (a.markerWidth + b.markerWidth) / 2
      || Math.abs(a.screenY - b.screenY) >= (a.markerHeight + b.markerHeight) / 2,
    `face overlap: ${a.key}, ${b.key}`);
  }
}

const camera = (k, width = 360, height = 260) => ({ width, height, zoom: { k } });
const projection = k => ([lon, lat]) => [lon * 4 / k, lat * 4 / k];

test("faces have fixed dimensions and exact mixed-country stations are never one true stack", () => {
  const units = [unit("a", 42, 55), unit("b", 42, 55), unit("c", 190, 80, "GER"), unit("d", 190, 80, "POL")];
  for (const [k, stackSize, clusterSize] of [[1, [32, 20], [40, 20]], [14, [46, 28], [48, 24]]]) {
    const viewport = camera(k);
    const markers = layoutDivisionMarkers(units, projection(k), viewport);
    const { markers: badges } = layoutForceSymbols(markers, [], viewport);
    assert.equal(badges.length, 2);
    const stack = badges.find(row => row.stationCount === 1);
    const cluster = badges.find(row => row.stationCount === 2);
    assert.deepEqual([stack.markerWidth, stack.markerHeight], stackSize);
    assert.equal(stack.units.length, 2);
    assert.deepEqual([cluster.markerWidth, cluster.markerHeight], clusterSize);
    assert.deepEqual(cluster.nationTags, ["GER", "POL"]);
    assert.equal(cluster.mixed, true);
    assert.equal(divisionMarkerUnit(cluster, [cluster.unit.id]), cluster.unit);
    assert.equal(stack.visible && cluster.visible, true);
    facesDoNotIntersect(badges);
  }
});

test("a single selection at reading zoom keeps its real station clear of nearby units", () => {
  const units = [unit("a", 130, 100), unit("b", 135, 105), unit("c", 135, 105)];
  const at = (k, selectedIds) => {
    const viewport = camera(k);
    const rows = layoutDivisionMarkers(units, projection(k), { ...viewport, selectedIds });
    const { markers } = layoutForceSymbols(rows, [], viewport);
    facesDoNotIntersect(markers);
    return markers;
  };
  assert.equal(at(6, ["a"]).length, 1);
  assert.equal(at(14, []).length, 1);
  assert.equal(at(14, ["a", "b"]).length, 1);
  const individual = at(14, ["a"]);
  assert.equal(individual.length, 2);
  assert.deepEqual(individual.find(row => row.selected).units.map(d => d.id), ["a"]);
  const stack = at(14, ["c"]).find(row => row.selected);
  assert.equal(stack.unit.id, "c");
  assert.equal(stack.stationCount, 1);
  assert.equal(stack.units.length, 2);
});

test("the regional view keeps nearby countries distinct and leaves a shared site neutral", () => {
  const units = [unit("a", 130, 130), unit("b", 145, 130, "POL"), unit("c", 120, 137),
    unit("d", 134, 125, "POL"), unit("e", 134, 125)];
  const viewport = camera(14);
  const markers = layoutDivisionMarkers(units, projection(14), { ...viewport, selectedIds: ["d"] });
  const rows = layoutForceSymbols(markers, [], viewport).markers.filter(row => row.visible);
  assert.equal(rows.length, 3);
  assert.deepEqual(rows.find(row => row.mixed).units.map(u => u.id), ["d", "e"]);
  assert.deepEqual(rows.find(row => row.nationTags.join() === "GER").units.map(u => u.id), ["a", "c"]);
  assert.equal(rows.find(row => row.nationTags.join() === "POL").unit.id, "b");
  assert.equal(rows.find(row => row.mixed).selected, true);
  facesDoNotIntersect(rows);
  const distant = layoutDivisionMarkers(units, projection(2), camera(2));
  assert.equal(distant.length, 1);
  assert.equal(distant[0].stationCount, 5);
});

test("a true division face, placed headquarters, and command summary retain separate hit areas and anchors", () => {
  const divisions = [unit("a", 100, 100), unit("b", 160, 100)];
  const headquarters = [hq("west", 100, 123), hq("east", 160, 100)];
  divisions[1].hqId = "east";
  const viewport = camera(14);
  const project = projection(14);
  const markers = layoutDivisionMarkers(divisions, project, { ...viewport, selectedIds: ["a"] });
  const command = layoutCommandMarkers({ divisions, headquarters }, project, { ...viewport, showHQ: true, level: "army" });
  const { markers: badges, commands, labelObstacles } = layoutForceSymbols(markers, command, viewport);
  const visible = [...badges, ...commands].filter(row => row.visible);
  assert.equal(visible.length, 5);
  facesDoNotIntersect(visible);
  assert.equal(labelObstacles.length, 5);
  assert.ok(commands.some(row => row.offsetX || row.offsetY));
  for (const row of commands) {
    assert.deepEqual([row.markerWidth, row.markerHeight], [54, 28]);
    assert.deepEqual(row.projected, command.markers.find(original => original.key === row.key).projected);
    assert.equal(row.screenX, row.anchorX + row.offsetX);
    assert.equal(row.screenY, row.anchorY + row.offsetY);
    assert.ok(Math.hypot(row.offsetX, row.offsetY) <= 86);
  }
  assert.deepEqual(badges.find(row => row.unit.id === "a").unit.anchor, divisions[0].anchor);
  const toScreen = (x, y) => project([x / 4, y / 4]);
  assert.deepEqual(queryDivisionSelection(divisions, project, {
    type: "rect", points: [toScreen(97, 97), toScreen(103, 103)],
  }, "GER"), ["a"]);
});

test("intermediate zoom reserves space for the selected name and close view shows only names that fit", () => {
  const divisions = [unit("a", 63, 60, "GER", "第1重型摩托化装甲师"), unit("b", 125, 60, "GER", "Second Infantry Division")];
  const overview = camera(14);
  const mid = layoutForceSymbols(layoutDivisionMarkers(divisions, projection(14), {
    ...overview, selectedIds: ["a"],
  }), [], overview);
  assert.deepEqual(mid.markers.map(row => row.label).filter(Boolean), []);
  assert.deepEqual(mid.markers.map(row => row.caption).filter(Boolean), ["第1重型摩托化装甲师"]);
  const close = camera(20);
  const detail = layoutForceSymbols(layoutDivisionMarkers(divisions, projection(20), close), [], close);
  assert.deepEqual(detail.markers.map(row => row.label).filter(Boolean).sort(), ["Second Infantry Division", "第1重型摩托化装甲师"]);
  assert.ok(detail.markers.some(row => row.labelOffsetY === 27));
  assert.ok(detail.markers.some(row => row.labelOffsetY !== 27));
  assert.equal(detail.labelObstacles.length, 4);
  assert.equal(detail.labelObstacles.every((a, i, all) => all.slice(i + 1).every(b =>
    Math.abs(a.x - b.x) >= a.w + b.w || Math.abs(a.y - b.y) >= a.h + b.h)), true);
});

test("the edge stays tappable and crowded headquarters fold into a same-role badge", () => {
  const viewport = camera(14, 64, 36);
  const west = hq("west", 2, 3);
  const east = hq("east", 7, 4);
  const command = layoutCommandMarkers({ headquarters: [west, east] }, projection(14), {
    ...viewport, showHQ: true, selectedHqId: west.id,
  });
  const { commands } = layoutForceSymbols([], command, viewport);
  const visible = commands.filter(row => row.visible);
  assert.equal(visible.length, 1);
  const [site] = visible;
  assert.equal(site.hq.id, west.id);
  assert.deepEqual(site.projected, projection(14)([west.anchor.lon, west.anchor.lat]));
  assert.equal(site.overflow[0].hq.id, east.id);
  assert.equal(commands.find(row => row.hq.id === east.id).foldedInto, site.key);
  assert.ok(site.screenX - site.markerWidth / 2 >= 0 && site.screenX + site.markerWidth / 2 <= viewport.width);
  assert.ok(site.screenY - site.markerHeight / 2 >= 0 && site.screenY + site.markerHeight / 2 <= viewport.height);
});

test("near the viewport edge a crowded division badge grows to represent both real stations", () => {
  const viewport = camera(14, 64, 36);
  const divisions = [unit("left", 2, 14), unit("right", 62, 14, "POL")];
  const raw = layoutDivisionMarkers(divisions, projection(14), viewport);
  const { markers } = layoutForceSymbols(raw, [], viewport);
  assert.equal(raw.length, 2);
  const [badge] = markers.filter(row => row.visible);
  assert.equal(markers.filter(row => row.visible).length, 1);
  assert.deepEqual([badge.markerWidth, badge.markerHeight], [48, 24]);
  assert.deepEqual(badge.units.map(row => row.id).sort(), ["left", "right"]);
  assert.deepEqual(badge.nationTags, ["GER", "POL"]);
  assert.equal(badge.stationCount, 2);
});

test("screen controls leave a reachable face without changing the station, including a tall dock", () => {
  const viewport = camera(21, 390, 844);
  const reserved = [{ x: 194, y: 778, w: 186, h: 60 }, { x: 294, y: 42, w: 80, h: 25 }];
  const divisions = [unit("stack", 219, 827), unit("companion", 219, 827), unit("top", 286, 42)];
  const raw = layoutDivisionMarkers(divisions, projection(21), viewport);
  const { markers, labelObstacles } = layoutForceSymbols(raw, [], { ...viewport, reserved });
  assert.equal(markers.filter(m => m.visible).length, 2);
  const lower = markers.find(m => m.unit.id === "stack");
  assert.ok(lower.screenY + lower.markerHeight / 2 < 718);
  assert.ok(Math.abs(lower.screenY - lower.offsetY - 827) < .001);
  assert.ok(labelObstacles.every((a, i) => labelObstacles.slice(i + 1).every(b =>
    Math.abs(a.x - b.x) >= a.w + b.w || Math.abs(a.y - b.y) >= a.h + b.h)));
});

test("country ink follows the map sovereign fill, then the scenario and default palettes", () => {
  const state = {
    sovereignBaseColors: { GER: "#abc" },
    scenarioCountriesByTag: { GER: { color_hex: "#112233" }, POL: { color_hex: "#c03040" } },
    resolvedDefaultCountryPalette: { GER: "#445566", FRA: "#336699" },
    countryPalette: { GER: "#778899", POL: "#ab0100", FRA: "#123456" },
  };
  assert.equal(divisionColor(state, "GER"), "#aabbcc");
  assert.equal(divisionColor(state, "POL"), "#c03040");
  assert.equal(divisionColor(state, "FRA"), "#336699");
  assert.equal(divisionColor(state, "X"), "#728796");
});

test("caption guides stop at printed labels and titles near the edge stay inside the map", () => {
  const label = { x: 32, y: 15, width: 80, height: 22 };
  const [dx, dy] = frontLabelOffset(label, [], { width: 180, height: 160 });
  assert.ok(label.x + dx >= 43 && label.y + dy >= 14);
  const boxes = [{ x: 32, y: 31, w: 14, h: 8 }, { x: 82, y: 47, w: 10, h: 7 }];
  assert.equal(labelGuide(label, 0, 64, boxes), "M0,-64L0,-56M0,-40L0,0");
  assert.equal(labelGuide(label, 0, 0, boxes), "");
  assert.equal(labelGuide(label, -32, 0, boxes), "M32,0L0,0");
  assert.equal(labelGuide(label, -32, 0, [{ x: 16, y: 15, h: 10, w: 16 }]), "");
});
