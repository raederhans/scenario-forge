import assert from "node:assert/strict";
import test from "node:test";
import { createRegionSearchController } from "../js/ui/sidebar/region_search_controller.js";

class FakeElement extends EventTarget {
  constructor(tagName, document) {
    super();
    this.tagName = tagName;
    this.document = document;
    this.children = [];
    this.attributes = new Map();
    this.className = "";
    this.value = "";
    this.textContent = "";
    this.classList = {
      contains: (name) => this.className.split(" ").includes(name),
      toggle: (name, force) => {
        const names = new Set(this.className.split(" ").filter(Boolean));
        const add = force ?? !names.has(name);
        if (add) names.add(name);
        else names.delete(name);
        this.className = [...names].join(" ");
      },
      add: (name) => this.classList.toggle(name, true),
      remove: (name) => this.classList.toggle(name, false),
    };
  }
  setAttribute(name, value) { this.attributes.set(name, String(value)); }
  getAttribute(name) { return this.attributes.get(name) ?? null; }
  removeAttribute(name) { this.attributes.delete(name); }
  appendChild(child) { this.children.push(child); child.parentNode = this; return child; }
  append(...children) { children.forEach((child) => this.appendChild(child)); }
  replaceChildren() { this.children = []; }
  focus() { this.document.activeElement = this; }
  scrollIntoView() {}
  remove() { this.parentNode.children = this.parentNode.children.filter((child) => child !== this); }
}

function setup({ selected = true, add = null } = {}) {
  const document = { createElement: (tag) => new FakeElement(tag, document) };
  const container = document.createElement("div");
  const entries = [
    ["id-z", "Alpha", "AA"],
    ["alpha-id", "Zulu", "AA"],
    ["id-a", "Aardvark alpha", "AA"],
    ["foreign", "Alpha abroad", "BB"],
    ...Array.from({ length: 35 }, (_, i) => [`bulk-${i}`, `Bulk ${String(i).padStart(2, "0")}`, "AA"]),
  ];
  const owners = new Map(entries.map(([id, , owner]) => [id, ` ${owner.toLowerCase()} `]));
  const calls = [];
  const additions = [];
  const state = { activeScenarioId: "scenario-a", sceneGeneration: 1, landIndex: new Map(entries.map(([id, label, owner]) => [id, {
    label, properties: { cntr_code: owner === "AA" ? "BB" : "AA" },
  }])) };
  const controller = createRegionSearchController({
    documentRef: document,
    state,
    t: (key) => key,
    getFeatureOwnerCode: (id) => owners.get(id),
    getFeatureLabel: (feature) => feature.label,
    selectLandFeatureById: (id) => { calls.push(id); return selected; },
    addRegionToSelection: add === null ? null : id => { additions.push(id); return add(id); },
  });
  controller.mount(container);
  controller.setCountry(" aa ");
  const block = container.children[0];
  const input = block.children[1].children[0];
  const actionGroup = add === null ? null : block.children[2];
  const results = block.children[add === null ? 2 : 3];
  const status = block.children[add === null ? 3 : 4];
  return {
    controller, container, block, input, results, status, calls, document, state, owners, additions, actionGroup,
    chooseMode(mode) {
      actionGroup.children[mode === "add" ? 1 : 0].dispatchEvent(new Event("click"));
    },
    search(value) { input.value = value; input.dispatchEvent(new Event("input")); },
    key(key) {
      const event = new Event("keydown", { cancelable: true, bubbles: true });
      event.key = key;
      let stopped = false;
      const stop = event.stopPropagation.bind(event);
      event.stopPropagation = () => { stopped = true; stop(); };
      input.dispatchEvent(event);
      return { prevented: event.defaultPrevented, stopped };
    },
    ids() { return results.children.map((node) => node.getAttribute("data-feature-id")); },
  };
}

test("filters by scenario ownership and matches labels and IDs case-insensitively with prefixes first", () => {
  const h = setup();
  h.search("  ALPHA  ");
  assert.deepEqual(h.ids(), ["id-z", "alpha-id", "id-a"]);
  assert.equal(h.status.textContent, "3 matching regions");
  h.search("ID-Z");
  assert.deepEqual(h.ids(), ["id-z"]);
  h.controller.setCountry("BB");
  h.search("alpha");
  assert.deepEqual(h.ids(), ["foreign"]);
});

test("explicit add mode supports keyboard and pointer selection without locating or closing results", () => {
  const h = setup({ add: () => true });
  h.search("alpha");
  assert.equal(h.actionGroup.getAttribute("role"), "group");
  assert.equal(h.actionGroup.hidden, false);
  assert.equal(h.actionGroup.children[0].getAttribute("aria-pressed"), "true");
  assert.equal(h.actionGroup.parentNode, h.results.parentNode, "actions stay outside listbox options");

  h.chooseMode("add");
  assert.equal(h.actionGroup.children[1].getAttribute("aria-pressed"), "true");
  assert.equal(h.document.activeElement, h.input);
  h.key("ArrowDown");
  h.key("Enter");
  assert.deepEqual(h.additions, ["id-z"]);
  assert.deepEqual(h.calls, []);
  assert.equal(h.status.textContent, "Region added to selection: Alpha");
  assert.equal(h.status.classList.contains("visually-hidden"), false);
  assert.equal(h.input.value, "alpha");
  assert.equal(h.input.getAttribute("aria-expanded"), "true");
  assert.equal(h.results.children[0].getAttribute("aria-selected"), "true");

  h.results.children[1].dispatchEvent(new Event("click"));
  assert.deepEqual(h.additions, ["id-z", "alpha-id"]);
  h.search("id-a");
  h.key("Enter");
  assert.deepEqual(h.additions, ["id-z", "alpha-id", "id-a"], "new query retains explicit add mode");
  h.chooseMode("locate");
  h.results.children[0].dispatchEvent(new Event("click"));
  assert.deepEqual(h.calls, ["id-a"]);
  assert.equal(h.actionGroup.hidden, true);
  assert.equal(h.input.getAttribute("aria-expanded"), "false");
});

test("failed addition remains in the list and reports an editable/availability error", () => {
  const h = setup({ add: () => false });
  h.search("id-z");
  h.chooseMode("add");
  h.key("Enter");
  assert.deepEqual(h.additions, ["id-z"]);
  assert.deepEqual(h.calls, []);
  assert.equal(h.status.textContent, "Region unavailable or not editable.");
  assert.equal(h.input.getAttribute("aria-expanded"), "true");
  assert.equal(h.input.value, "id-z");
  h.key("Escape");
  h.search("id-z");
  assert.equal(h.actionGroup.children[0].getAttribute("aria-pressed"), "true");
  assert.equal(h.status.classList.contains("visually-hidden"), true);
  h.key("Enter");
  assert.deepEqual(h.calls, ["id-z"], "closing the list restores its default locate operation");
});

test("stale scene, removed parcel and changed ownership cannot add the old result", () => {
  for (const change of [h => { h.state.activeScenarioId = "scenario-b"; },
    h => h.state.landIndex.delete("id-z"), h => h.owners.set("id-z", "BB")]) {
    const h = setup({ add: () => true });
    h.search("id-z");
    h.chooseMode("add");
    change(h);
    h.key("Enter");
    assert.deepEqual(h.additions, []);
    assert.deepEqual(h.calls, []);
    assert.equal(h.status.textContent, "Region unavailable or not editable.");
  }
});

test("same-name result rows show their own region context even within one country", () => {
  const document = { createElement: tag => new FakeElement(tag, document) };
  const container = document.createElement("div");
  const controller = createRegionSearchController({
    documentRef: document,
    state: { landIndex: new Map([
      ["a", { label: "Springfield", properties: { admin1_group: "Illinois", owner: "AA" } }],
      ["b", { label: "Springfield", properties: { admin1_group: "Missouri", owner: "AA" } }],
      ["c", { label: "Springfield", properties: { admin1_group: "Province", owner: "BB" } }],
    ]) },
    t: key => key,
    getFeatureOwnerCode: (_id, feature) => feature.properties.owner,
    getFeatureLabel: feature => feature.label,
    getOwnerLabel: owner => owner === "AA" ? "First country" : "Second country",
    selectLandFeatureById: () => true,
  });
  controller.mount(container);
  const block = container.children[0];
  const input = block.children[1].children[0];
  const results = block.children[2];
  const search = () => { input.value = "Springfield"; input.dispatchEvent(new Event("input")); };
  search();
  assert.deepEqual(results.children.map(row => row.children[1].textContent), [
    "First country · Illinois · a", "First country · Missouri · b", "Second country · Province · c",
  ]);
  controller.setCountry("AA");
  search();
  assert.deepEqual(results.children.map(row => row.children[1].textContent), ["Illinois · a", "Missouri · b"]);
});

test("limits results to 30 and appends a disabled refinement hint", () => {
  const h = setup();
  h.search("bulk");
  assert.equal(h.results.children.length, 31);
  const note = h.results.children[30];
  assert.equal(note.getAttribute("aria-disabled"), "true");
  assert.equal(note.textContent, "Showing first 30 matches. Refine the search.");
  assert.equal(h.status.textContent, "35 matching regions");
});

test("arrow navigation wraps, updates ARIA, and Enter selects the active region", () => {
  const h = setup();
  h.search("alpha");
  h.key("ArrowUp");
  assert.equal(h.input.getAttribute("aria-activedescendant"), "regionSearchOption-2");
  h.key("ArrowDown");
  assert.equal(h.results.children[0].getAttribute("aria-selected"), "true");
  assert.equal(h.results.children[2].getAttribute("aria-selected"), "false");
  h.key("Enter");
  assert.deepEqual(h.calls, ["id-z"]);
  assert.equal(h.status.textContent, "Selected Alpha (id-z)");
  assert.equal(h.input.value, "Alpha");
  assert.equal(h.input.getAttribute("aria-expanded"), "false");
  assert.equal(h.input.getAttribute("aria-activedescendant"), null);
  assert.equal(h.document.activeElement, h.input);
});

test("single match is selected by Enter without arrow navigation; multiple matches require an active option", () => {
  const h = setup();
  h.search("alpha");
  h.key("Enter");
  assert.deepEqual(h.calls, []);
  h.search("id-z");
  h.key("Enter");
  assert.deepEqual(h.calls, ["id-z"]);
});

test("Escape closes then clears, consuming only those two steps", () => {
  const h = setup();
  h.search("alpha");
  assert.deepEqual(h.key("Escape"), { prevented: true, stopped: true });
  assert.equal(h.input.value, "alpha");
  assert.equal(h.results.classList.contains("hidden"), true);
  assert.deepEqual(h.key("Escape"), { prevented: true, stopped: true });
  assert.equal(h.input.value, "");
  assert.equal(h.results.children.length, 0);
  assert.deepEqual(h.key("Escape"), { prevented: false, stopped: false });
});

test("same normalized country preserves input and results; a changed or empty country clears", () => {
  const h = setup();
  h.search("alpha");
  h.key("ArrowDown");
  const first = h.results.children[0];
  h.controller.setCountry("AA");
  assert.equal(h.input.value, "alpha");
  assert.equal(h.results.children[0], first);
  assert.equal(h.input.getAttribute("aria-activedescendant"), "regionSearchOption-0");
  h.controller.setCountry("BB");
  assert.equal(h.input.value, "");
  assert.equal(h.results.children.length, 0);
  h.controller.setCountry("");
  assert.equal(h.block.classList.contains("hidden"), false);
});

test("click selects and failure announces that the region is not loaded", () => {
  const h = setup({ selected: false });
  h.search("id-z");
  h.results.children[0].dispatchEvent(new Event("click"));
  assert.deepEqual(h.calls, ["id-z"]);
  assert.equal(h.status.textContent, "Region is not loaded yet.");
  const success = setup();
  success.search("id-z");
  success.results.children[0].dispatchEvent(new Event("click"));
  assert.equal(success.status.textContent, "Selected Alpha (id-z)");
});

test("empty query has no results, no matches is announced, and destroy detaches the UI", () => {
  const h = setup();
  h.search("missing");
  assert.equal(h.status.textContent, "No matching regions");
  h.search("  ");
  assert.equal(h.results.children.length, 0);
  assert.equal(h.status.textContent, "");
  h.controller.destroy();
  assert.equal(h.container.children.length, 0);
  h.search("alpha");
  assert.equal(h.results.children.length, 0);
});

test("matches the source name when the UI shows a translated label", () => {
  const document = { createElement: (tag) => new FakeElement(tag, document) };
  const container = document.createElement("div");
  const controller = createRegionSearchController({
    documentRef: document,
    state: { landIndex: new Map([
      ["DE300", { label: "柏林", properties: { name: "Berlin" } }],
      ["DE600", { label: "汉堡", properties: { name: "Hamburg" } }],
    ]) },
    t: (key) => key,
    getFeatureOwnerCode: () => "GER",
    getFeatureLabel: (feature) => feature.label,
    selectLandFeatureById: () => true,
  });
  controller.mount(container);
  controller.setCountry("GER");
  const block = container.children[0];
  const input = block.children[1].children[0];
  input.value = "ber";
  input.dispatchEvent(new Event("input"));
  const results = block.children[2];
  assert.deepEqual(results.children.map((node) => node.getAttribute("data-feature-id")), ["DE300"]);
  assert.equal(results.children[0].children[1].textContent, "DE300 · Berlin");
  assert.equal(block.children[3].textContent, "1 matching region");
});

test("ignores Enter, arrows, and Escape while an IME composition is active", () => {
  const h = setup();
  h.search("zulu");
  assert.deepEqual(h.ids(), ["alpha-id"]);
  for (const key of ["Enter", "ArrowDown", "Escape"]) {
    const event = new Event("keydown", { cancelable: true, bubbles: true });
    event.key = key;
    event.isComposing = true;
    h.input.dispatchEvent(event);
    assert.equal(event.defaultPrevented, false);
  }
  assert.deepEqual(h.calls, []);
  assert.equal(h.input.value, "zulu");
  assert.equal(h.input.getAttribute("aria-expanded"), "true");
});

test("shares the country search input: lists regions, keeps the query on select, and re-filters countries when cleared", () => {
  const document = { createElement: (tag) => new FakeElement(tag, document) };
  const container = document.createElement("div");
  const input = document.createElement("input");
  let countryFilterRuns = 0;
  const controller = createRegionSearchController({
    documentRef: document,
    state: { landIndex: new Map([["DE300", { label: "柏林", properties: { name: "Berlin" } }]]) },
    t: (key) => key,
    getFeatureOwnerCode: () => "GER",
    getFeatureLabel: (feature) => feature.label,
    selectLandFeatureById: () => true,
    focusGeoBounds: () => {},
  });
  controller.mount(container, { input });
  input.addEventListener("input", () => { countryFilterRuns += 1; });
  const block = container.children[0];
  const [results] = block.children;
  assert.equal(block.children.length, 2, "only results and status are added; no second input");
  assert.equal(input.getAttribute("role"), "combobox");

  input.value = "ber";
  input.dispatchEvent(new Event("input"));
  assert.deepEqual(results.children.map((node) => node.getAttribute("data-feature-id")), ["DE300"]);

  results.children[0].dispatchEvent(new Event("click"));
  assert.equal(input.value, "ber", "selecting a region leaves the shared query untouched");

  const runsBefore = countryFilterRuns;
  const escape = new Event("keydown", { cancelable: true });
  escape.key = "Escape";
  input.dispatchEvent(escape);
  assert.equal(input.value, "");
  assert.equal(countryFilterRuns, runsBefore + 1, "clearing re-runs the country list filter");
});

test("shared search keeps its filter during additions and respects IME composition in add mode", () => {
  const document = { createElement: tag => new FakeElement(tag, document) };
  const container = document.createElement("div");
  const input = document.createElement("input");
  const additions = [];
  let filterRuns = 0;
  const controller = createRegionSearchController({
    documentRef: document,
    state: { landIndex: new Map([["SH1", { label: "上海", properties: { name: "Shanghai" } }]]) },
    t: key => key,
    getFeatureOwnerCode: () => "CHI",
    getFeatureLabel: feature => feature.label,
    selectLandFeatureById: () => assert.fail("add mode should not locate"),
    addRegionToSelection: id => { additions.push(id); return true; },
  });
  controller.mount(container, { input });
  input.addEventListener("input", () => { filterRuns++; });
  const [actions, results, status] = container.children[0].children;
  assert.equal(container.children[0].children.length, 3, "one external action group joins the existing results and status");
  input.value = "shanghai";
  input.dispatchEvent(new Event("input"));
  actions.children[1].dispatchEvent(new Event("click"));
  const composing = new Event("keydown", { cancelable: true });
  composing.key = "Enter";
  composing.isComposing = true;
  input.dispatchEvent(composing);
  assert.equal(composing.defaultPrevented, false);
  assert.deepEqual(additions, []);
  const enter = new Event("keydown", { cancelable: true });
  enter.key = "Enter";
  input.dispatchEvent(enter);
  assert.equal(enter.defaultPrevented, true);
  assert.deepEqual(additions, ["SH1"]);
  assert.equal(input.value, "shanghai");
  assert.equal(filterRuns, 1);
  assert.equal(results.classList.contains("hidden"), false);
  assert.equal(status.textContent, "Region added to selection: 上海");
});
