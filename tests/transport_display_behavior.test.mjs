import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import topojson from "../vendor/topojson-client.min.js";
import { corridorTables } from "../tools/build_transport_corridor_tables.mjs";
import { loadTransportCountryPack } from "../js/core/transport_country_overlay.js";
import { attachTransportCorridors } from "../js/core/transport_corridors.js";
import { resolveTransportOverviewLineStrategy } from "../js/core/transport_capability_registry.js";
import { buildTransportOverviewLineStrokeSpecs } from "../js/core/renderer/transport_line_label_policy.js";
import { getTransportOverviewPortLabelText } from "../js/core/renderer/transport_facility_display_policy.js";
import { captureScenarioActivationState, commitScenarioActivationState } from "../js/core/state/actions/scenario_activation_actions.js";
import { createTransportPackSourceGateReport } from "../js/core/transport_pack_resolver.js";
import { createHash } from "node:crypto";
import { buildTransportFamilySummaryText } from "../js/ui/toolbar/appearance_transport_summary.js";
import { loadTransportViewData, transportView } from "./helpers/transport_display_view.mjs";

const data = await loadTransportViewData();
const ranges = {
  modern: [[.3,2,0,0], [1.5,6,1,4], [3,10,3,10]],
  historical: [[.2,1.5,0,0], [1,4,0,0], [2,8,1,4]],
};
const facilities = {
  modern: [[12,10,72,0], [25,20,48,10], [45,35,32,22]],
  historical: [[6,5,96,0], [12,10,64,5], [20,16,44,10]],
};
const mp = 1440 * 900 / 1e6;
function verifySpacing(points, minimum) {
  points.forEach(({screenPoint: [x,y]}, i) => {
    for (const {screenPoint: [u,v]} of points.slice(0,i)) assert.ok(Math.hypot(x-u,y-v) >= minimum);
  });
}
for (const [region, center] of [["Europe",[10,50]], ["East China",[120,31]], ["Northeast US",[-74,41]]]) {
  for (const profile of ["modern", "historical"]) {
    test(`${region}, ${profile}: density, shared spacing and label budget at three scales`, () => {
      const view = transportView(data);
      for (const [tier,k] of [1,3,6].entries()) {
        view.setView(center,k,profile === "historical");
        const range = ranges[profile][tier];
        for (const [i,family] of ["rail","road"].entries()) {
          const paths = view.drawLines(family);
          const density = view.density(paths);
          assert.ok(density >= range[2*i] && density <= range[2*i+1], `${family} k=${k}: ${density}`);
          if (k === 1 && family === "rail") {
            assert.ok(paths.size > 0);
            assert.ok([...paths].every(f => f.properties.class === "mainline" && f.corridor.radians * 252.7127846 >= 23));
          }
          if (family === "road" && (k === 3 || profile === "historical")) {
            assert.ok([...paths].every(f => f.properties.class === "motorway"));
          }
          const summary = buildTransportFamilySummaryText({ familyId: family, state: view.state, metrics: view.metrics,
            masterEnabled: true, familyEnabled: true });
          assert.equal(summary, paths.size.toLocaleString() + " " + (family === "rail" ? "railways" : "roads"));
        }
        view.owner.drawAirportsLayer(k);
        view.owner.drawPortsLayer(k);
        const [airports,ports,gap,labels] = facilities[profile][tier];
        for (const [family,limit] of [["airport",airports],["port",ports]]) {
          const points = view.points.filter(p => p.familyId === family);
          assert.ok(points.length > 0 && points.length <= Math.floor(mp*limit));
          assert.ok(points.every(p => p.properties.importance_rank >= (profile === "modern" && k === 6 ? 2 : 3)));
        }
        verifySpacing(view.points,gap);
        const drawn = view.owner.drawPendingLabels(k);
        assert.equal(drawn,view.labels.length);
        assert.ok(drawn <= Math.floor(mp*labels));
        if (profile === "modern" && k > 1) assert.ok(drawn > 0);
        if (profile === "historical") assert.equal(drawn,0);
      }
    });
  }
}

test("rail mainlines at regional and local scales and local modern motorways receive casing", () => {
  for (const profile of ["modern","historical"]) for (const scale of [1,3,6,9]) for (const family of ["rail","road"]) {
    const strategy = resolveTransportOverviewLineStrategy(family, {}, {scale,profile});
    for (const lineClass of strategy.allowedClasses) {
      const style = strategy.styles[lineClass];
      const specs = buildTransportOverviewLineStrokeSpecs({ family, lineClass, ...style, color: "#762832" }, {strategy,k:scale});
      const cased = family === "rail" ? scale >= 1.65 && lineClass === "mainline"
        : profile === "modern" && scale >= 4.1 && lineClass === "motorway";
      assert.equal(specs.length, cased ? 2 : 1);
      assert.equal(specs.at(-1).strokeStyle, "#762832");
      assert.deepEqual(specs.at(-1).dash,family === "rail" ? [5/scale,3/scale] : []);
      if (cased) {
        assert.ok(Math.abs((specs[0].lineWidth-specs[1].lineWidth)*scale - (family === "rail" ? 1 : .6)) < 1e-9);
        assert.equal(specs[0].opacity, family === "rail" ? .78 : .3);
        assert.equal(specs[0].strokeStyle, "#fff8eb");
      }
    }
  }
});

test("era hub connectors qualify for casing from regional scale", () => {
  for (const scale of [1, 3, 6]) {
    const strategy = resolveTransportOverviewLineStrategy("rail", {}, {scale, profile: "historical"});
    const style = strategy.styles.regional || strategy.styles.mainline;
    const specs = buildTransportOverviewLineStrokeSpecs({
      family: "rail", lineClass: "regional", hubConnector: true, ...style, color: "#38485A",
    }, {strategy, k: scale});
    assert.equal(specs.length, scale === 1 ? 1 : 2);
    if (scale === 6) {
      const modern = resolveTransportOverviewLineStrategy("rail", {}, {scale, profile: "modern"});
      assert.equal(style.width, modern.styles.regional.width);
      assert.equal(style.opacity, modern.styles.regional.opacity);
    }
  }
});

test("entering a new historical scenario applies defaults once", () => {
  const state = {activeScenarioId:"modern_world", showRoad:true, showAirports:true};
  const activate = id => commitScenarioActivationState(state, {...captureScenarioActivationState(state).values,
    activeScenarioId:id, useDefaultRuntimePoliticalTopology:false});
  activate("hoi4_1936");
  assert.deepEqual([state.showRoad,state.showAirports],[false,false]);
  state.showRoad = state.showAirports = true;
  activate("hoi4_1936");
  assert.deepEqual([state.showRoad,state.showAirports],[true,true]);
  activate("hoi4_1939");
  assert.deepEqual([state.showRoad,state.showAirports],[false,false]);
});

test("historical port names use locality alone", () => {
  const label = properties => getTransportOverviewPortLabelText(properties, "name", {profile:"historical"});
  const port = {name:"Rotterdam International (RTM)", iata:"RTM", legal_designation_label:"Global hub port"};
  assert.equal(label(port),"");
  assert.equal(label({...port,city:"Rotterdam (RTM) · Global hub port"}),"Rotterdam");
});

test("same-class reversed boundary segments share a precomputed length and keep their country tags", () => {
  const line = (x,y,lineClass,iso,segment) => ({type:"Feature", properties:{class:lineClass,country_iso:iso,segment},
    geometry:{type:"LineString",coordinates:[[x,0],[y,0]]}});
  const features = [line(0,1,"mainline","DE",0),line(2,1.00001,"mainline","FR",1),line(2,3,"regional","FR",2)];
  const collection = {features};
  const table = corridorTables(collection,"rail");
  assert.deepEqual(table.corridor_index,[0,0,1]);
  assert.deepEqual(table.corridor_len_hm,[2224,1112]);
  attachTransportCorridors(collection,table);
  assert.equal(features[0].corridor,features[1].corridor);
  assert.deepEqual(features.map(f=>[f.properties.country_iso,f.properties.segment]),[["DE",0],["FR",1],["FR",2]]);
});

test("German preview lines and major stations share the actual map budgets", async t => {
  t.mock.method(globalThis,"fetch", async path => new Response(readFileSync(new URL("../"+path,import.meta.url))));
  const collectionsByLayer = await loadTransportCountryPack("germany_rail", {topojsonClient:topojson});
  const view = transportView(data);
  view.state.transportCountryOverlayState = {packsById:{germany_rail:{family:"rail",packId:"germany_rail",iso2:"DE",
    completeness:"complete",status:"ready",inView:true,collectionsByLayer}}};
  for (const k of [6,9]) {
    view.setView([10,50],k);
    const paths = view.drawLines("rail");
    assert.ok(view.metrics["drawRailwaysLayer:germany_rail"].visibleFeatureCount > 0);
    assert.ok([...paths].every(f=>f.properties.country_iso !== "DE"));
    const local = view.points.filter(p=>p.packId === "germany_rail");
    assert.equal(local.length > 0,k >= 8);
    view.owner.drawAirportsLayer(k);
    view.owner.drawPortsLayer(k);
    verifySpacing(view.points,32);
    assert.ok(view.points.length <= Math.floor(mp*45) + Math.floor(mp*35));
  }
});

test("preview manifests match published bytes, counts and source gates", () => {
  const read = path => readFileSync(new URL("../"+path,import.meta.url));
  const catalog = JSON.parse(read("data/transport_layers/country_coverage.json"));
  for (const [id,{family}] of Object.entries(catalog)) {
    if (family !== "rail" && family !== "road") continue;
    const manifest = JSON.parse(read("data/transport_layers/"+id+"/manifest.json"));
    assert.deepEqual(createTransportPackSourceGateReport(id,manifest).reasons,[]);
    for (const [key,artifact] of Object.entries(manifest.preview_artifacts)) {
      const bytes = read(manifest.paths.preview[key]), payload = JSON.parse(bytes);
      assert.equal(artifact.sha256,createHash("sha256").update(bytes).digest("hex"));
      assert.equal(artifact.size_bytes,bytes.length);
      assert.equal(artifact.feature_count,manifest.feature_counts.preview[key]);
      assert.equal(artifact.feature_count,(payload.features || payload.objects[key].geometries).length);
    }
  }
});

test("era backbone keeps hub connectors and admits thinned supply nodes from regional scale", () => {
  const era = JSON.parse(readFileSync(new URL("../data/transport_layers/hoi4_era_rail/era_rail.geojson",import.meta.url)));
  const view = transportView({...data, scenarioEraRailwaysData:era, showEraRailways:true});
  for (const [k,level,gap] of [[1,3,96],[3,2,64],[6,1,44]]) {
    view.setView([10,50],k,true);
    view.state.activeScenarioId = "hoi4_1936";
    const rails = [...view.drawLines("rail")];
    assert.ok(rails.some(f => f.properties.level >= level));
    assert.ok(rails.every(f => f.properties.level >= level || f.properties.hubConnector));
    if (k === 1) assert.ok(rails.some(f => f.properties.level < level));
    const nodes = view.points.filter(p => p.properties.kind === "supply_node");
    assert.equal(nodes.length > 0,k >= 3);
    view.owner.drawAirportsLayer(k);
    view.owner.drawPortsLayer(k);
    verifySpacing(view.points,gap);
  }
});

test("a long route crossing the view is charged only for its on-screen length", () => {
  // 横跨 340° 经度的干线在 k=30 时整条投影远超一屏的线墨预算，但屏幕上只露出一屏宽。
  const line = { type: "Feature", properties: { class: "mainline" },
    geometry: { type: "LineString", coordinates: Array.from({ length: 69 }, (_, i) => [-170 + i * 5, 0]) } };
  const view = transportView({ railwaysData: { type: "FeatureCollection", features: [line] },
    roadsData: { type: "FeatureCollection", features: [] } });
  view.setView([0, 0], 30);
  assert.deepEqual([...view.drawLines("rail")], [line]);
});
