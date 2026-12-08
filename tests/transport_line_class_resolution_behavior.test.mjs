import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { UI_COPY_CATALOG } from "../js/core/i18n_catalog.js";
import {
  resolveLinkedTransportOverviewScopeAndThreshold,
  resolveTransportOverviewLineStrategy,
} from "../js/core/transport_capability_registry.js";
import {
  getIncludedTransportOverviewLineClass,
  getTransportOverviewLineFeatureClass,
  resolveTransportLineClassFromProperties,
} from "../js/core/transport_overview_visibility_policy.js";
import { createTransportPackSourceGateReport } from "../js/core/transport_pack_resolver.js";
import { buildTransportMasterDiagnostic } from "../js/ui/toolbar/layer_status_diagnostics.js";

test("roads accept the four supported classes and their links", () => {
  for (const roadClass of ["motorway", "trunk", "primary", "secondary"]) {
    for (const suffix of ["", "_link"]) {
      assert.equal(resolveTransportLineClassFromProperties("road", { road_class: roadClass + suffix }), roadClass);
    }
  }
  assert.equal(resolveTransportLineClassFromProperties("road", { road_class: "service_link" }), "");
});

test("rail classes follow source field precedence and exact category codes", () => {
  const cases = [
    [{ line_class: "high_speed" }, "mainline"],
    [{ line_class: "trunk" }, "regional"],
    [{ line_class: "branch", network_class: "A", strategic_network: "S" }, "secondary"],
    [{ line_class: "service" }, "secondary"],
    [{ line_class: "other" }, "secondary"],
    [{ network_class: "A", strategic_network: "S", railway: "tram" }, "mainline"],
    [{ network_class: "A" }, "regional"],
    [{ railway: "rail" }, "regional"],
    [{ railway: "narrow_gauge", rail_category: "1100" }, "secondary"],
    [{ rail_category: "1101,1102,1104" }, "regional"],
    [{ rail_category: "1200,1100" }, "regional"],
    [{ rail_category: "11101,11040" }, "secondary"],
    [{ code_ligne: "001" }, "regional"],
    [{ elr: "ABC" }, "regional"],
  ];
  for (const [properties, expected] of cases) {
    assert.equal(resolveTransportLineClassFromProperties("rail", properties), expected);
  }
});

test("status gates explicit and inferred classes, and valid classes take precedence", () => {
  for (const [family, properties] of [
    ["road", { class: "trunk", road_class: "primary" }],
    ["rail", { class: "mainline", railway: "rail" }],
  ]) {
    assert.equal(getTransportOverviewLineFeatureClass(family, { properties }), properties.class);
    const inactive = { ...properties, status: "closed" };
    assert.equal(resolveTransportLineClassFromProperties(family, inactive), "");
    assert.equal(getTransportOverviewLineFeatureClass(family, { properties: inactive }), "");
  }
  const properties = { class: "unknown", status: "active", road_class: "primary_link" };
  assert.equal(getTransportOverviewLineFeatureClass("rail", { properties }), "regional");
  assert.equal(getTransportOverviewLineFeatureClass("road", { properties }), "primary");
});

for (const country of ["china", "france", "germany", "india", "japan", "russia", "uk", "usa"]) {
  for (const [family, layer] of [["rail", "railways"], ["road", "roads"]]) {
    test(`${country} ${family} preview includes visible lines at the default reach`, async (t) => {
      const path = `../data/transport_layers/${country}_${family}/${layer}.preview.topo.json`;
      const topology = JSON.parse(await readFile(new URL(path, import.meta.url), "utf8"));
      const scope = resolveLinkedTransportOverviewScopeAndThreshold(family, 0.62);
      const strategy = resolveTransportOverviewLineStrategy(family, scope, { scale: 8 });
      const geometries = Object.values(topology.objects).flatMap(object => object.geometries);
      const visible = geometries.filter(feature => getIncludedTransportOverviewLineClass(family, feature, strategy));
      assert.ok(visible.length > 0);
      t.diagnostic(`${visible.length}/${geometries.length}`);
    });
  }
}

test("the transport status line reads in Chinese when families are selected", () => {
  const translate = key => UI_COPY_CATALOG[key]?.zh ?? key;
  const { summary } = buildTransportMasterDiagnostic({ showTransport: true, showRail: true }, { translate });
  assert.match(summary, /已选 1 类/);
  assert.doesNotMatch(summary, /overview families/i);
});

for (const packId of ["germany_rail", "france_road", "usa_airport", "uk_port"]) {
  test(`${packId} passes the source gate with only preview paths, as published on Pages`, async () => {
    const path = `../data/transport_layers/${packId}/manifest.json`;
    const manifest = JSON.parse(await readFile(new URL(path, import.meta.url), "utf8"));
    assert.equal(createTransportPackSourceGateReport(packId, manifest).passed, true);
    const published = { ...manifest, paths: { ...manifest.paths, full: {} } };
    const report = createTransportPackSourceGateReport(packId, published);
    assert.deepEqual(report.reasons, []);
    const withoutPreview = { ...manifest, paths: { ...manifest.paths, preview: {} } };
    assert.equal(createTransportPackSourceGateReport(packId, withoutPreview).passed, false);
  });
}
