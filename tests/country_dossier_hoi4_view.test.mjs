import assert from "node:assert/strict";
import test from "node:test";

import { state } from "../js/core/state.js";
import { commitChange } from "../js/core/state/changes.js";
import { openCountryDossier } from "../js/ui/country_dossier.js";
import { harness, Node } from "./helpers/toolbar_document_fixture.mjs";

const name = (zh, en) => ({ zh, en });

function render(context, scenarioId, doc, profile, options = {}) {
  context.after(() => globalThis.document.querySelector(".cd-close")?.click());
  const { doc: document, add } = harness(context);
  document.head = add("head", document);
  document.createElement = (tag) => {
    const node = new Node(tag, document);
    node.style.setProperty = (key, value) => { node.style[key] = value; };
    Object.defineProperty(node, "firstChild", { get: () => node.children[0] });
    node.replaceWith = (next) => {
      const parent = node.parentElement;
      parent.children[parent.children.indexOf(node)] = next;
      next.parentElement = parent;
      node.parentElement = null;
    };
    node.append = (...children) => children.forEach((child) => {
      node.appendChild(typeof child === "string" ? Object.assign(new Node("#text", document), { textContent: child }) : child);
    });
    return node;
  };
  const language = state.currentLanguage;
  state.currentLanguage = "zh";
  context.after(() => { state.currentLanguage = language; });
  openCountryDossier({
    scenarioId, doc: {
      as_of: "1936-01-01", subtypes: {}, ideologies: { democratic: {} },
      policy_groups: { development: [], political: ["press"], social: [], labour: [], economy: [], military: [] },
      policies: { press: { name: name("新闻出版", "Press"), options: [{ name: name("新闻自由", "Free press") }] } },
      ...doc,
    },
    profile: { ideology: "democratic", leader: { name: name("领袖", "Leader") }, ...profile },
    zh: true, name: "示例", color: "#123456", facts: [], getTerritory: () => ({ features: [], owned: [] }),
    ...options,
  });
  return document;
}

test("HOI4 弹层显示开局简介、政党依据及细分类型、政策贯彻程度与原型名", (context) => {
  const doc = render(context, "hoi4_1936", {
    enforcement: { strict: name("严格执行", "Strictly enforced") },
    archetypes: { parliamentary: { name: name("议会民主制", "Parliamentary Democracy") } },
    party_subtypes: { liberalism: { ideology: "democratic", name: name("自由主义", "Liberalism") } },
  }, {
    summary: name("新议会刚刚开幕。", "Parliament has just opened."),
    parties: [
      { ideology: "fascism", ruling: true, share: 39.06, name: name("执政党", "Government") },
      { ideology: "democratic", subtype: "liberalism", share: 60.94, name: name("反对党", "Opposition") },
      { ideology: "democratic", subtype: "liberalism", share: 0, name: name("小党", "Minor party") },
    ],
    parties_basis: { kind: "election", text: name("按下院席位计算。", "Share of seats.") },
    policies: { press: [0, "strict"] }, policies_source: { kind: "archetype", archetype: "parliamentary" },
  });
  assert.equal(doc.querySelector(".cd-opening-summary").textContent, "新议会刚刚开幕。");
  const parties = doc.querySelector(".cd-parties");
  assert.equal(parties.querySelector(".cd-note").textContent, "按下院席位计算。");
  assert.equal(parties.querySelector(".cd-donut").querySelectorAll("circle").length, 2);
  assert.equal(parties.querySelector(".is-ruling").querySelector("em").textContent, "39.1%");
  assert.equal(parties.querySelector(".is-ruling").querySelector("small").textContent, "法西斯 · 执政");
  assert.equal(parties.querySelectorAll("li")[0].querySelector("small").textContent, "自由主义");
  assert.deepEqual(parties.querySelectorAll("li").map(row => row.querySelector("em").textContent || ""), ["60.9%", "39.1%", ""]);
  assert.equal(parties.querySelectorAll(".is-ruling").length, 1);
  assert.equal(doc.querySelector(".cd-policy").querySelector("em").textContent, "严格执行");
  const notes = doc.querySelectorAll(".cd-note").map(node => node.textContent);
  assert.ok(notes.includes("档位标记表示所处位置，文字表示贯彻程度。"));
  assert.ok(notes.includes("按政体类型推定：议会民主制"));
});

test("混合来源档案仅标记由原型补齐的政策卡", (context) => {
  const doc = render(context, "hoi4_1939", {
    archetypes: { parliamentary: { name: name("议会民主制", "Parliamentary Democracy") } },
    policy_groups: { development: [], political: ["press", "assembly"], social: [], labour: [], economy: [], military: [] },
    policies: {
      press: { name: name("新闻出版", "Press"), options: [{ name: name("新闻自由", "Free press") }] },
      assembly: { name: name("集会", "Assembly"), options: [{ name: name("自由集会", "Free assembly") }] },
    },
  }, {
    policies: { press: [0], assembly: [0] },
    policies_source: { kind: "manual", archetype: "parliamentary", inferred: ["assembly"] },
  });
  assert.deepEqual(doc.querySelectorAll(".cd-policy").map(card => [card.title, card.classList.contains("is-inferred")]),
    [["新闻自由", false], ["自由集会", true]]);
  assert.ok(doc.querySelectorAll(".cd-note").some(node => node.textContent === "未逐项编写的政策按政体类型推定：议会民主制，以虚线框标出"));
});

test("TNO 弹层保留数值执行度和百分比说明", (context) => {
  const doc = render(context, "tno_1962", {}, { policies: { press: [0, 72] } });
  assert.equal(doc.querySelector(".cd-policy").querySelector("em").textContent, "72%");
  assert.deepEqual(doc.querySelectorAll(".cd-note").map(node => node.textContent), ["短线为所处档位，百分比为执行度"]);
});

test("档位可逐档调整，变更后就地刷新并标记已调整，可单项与整体还原", async (context) => {
  const positions = { industry: 1 };
  const calls = [];
  const editor = {
    getPolicies: () => ({ industry: [positions.industry] }),
    isAdjusted: (category) => category === "industry" && positions.industry !== 1,
    hasAdjustments: () => positions.industry !== 1,
    step: (category, delta) => { calls.push([category, delta]); positions[category] += delta; },
    reset: (category) => { calls.push(["reset", category]); positions[category] = 1; },
    resetAll: () => { calls.push(["reset-all"]); positions.industry = 1; },
  };
  const levels = ["手工", "机械化", "中级", "高精尖"].map((zh) => ({ name: name(zh, zh) }));
  const doc = render(context, "modern_world", {
    policy_groups: { development: ["industry"], political: [], social: [], labour: [], economy: [], military: [] },
    policies: { industry: { name: name("工业发展", "Industry"), options: levels } },
  }, { policies: { industry: [1] } }, { editor });
  const card = () => doc.querySelector(".cd-development").querySelector(".cd-policy");
  assert.equal(card().querySelectorAll(".is-on").length, 2);
  assert.equal(card().querySelector(".cd-reset"), null);
  const resetAll = doc.querySelector(".cd-reset-all");
  assert.equal(resetAll.hidden, true);

  card().querySelector('[data-action="next"]').click();
  commitChange({ domains: ["inspector"], reason: "set-country-policy-level" });
  assert.deepEqual(calls, [["industry", 1]]);
  // 国家发展连续点亮到新档位，并带“已调整”标记与单项还原。
  assert.equal(card().querySelectorAll(".is-on").length, 3);
  assert.ok(card().classList.contains("is-adjusted"));
  assert.equal(card().querySelector(".cd-adjusted-mark").textContent, "已调整");
  assert.equal(resetAll.hidden, false);

  card().querySelector('[data-action="next"]').click();
  commitChange({ domains: ["inspector"], reason: "set-country-policy-level" });
  assert.equal(card().querySelector('[data-action="next"]').disabled, true);

  card().querySelector('[data-action="reset"]').click();
  commitChange({ domains: ["inspector"], reason: "reset-country-policy-level" });
  assert.equal(card().querySelectorAll(".is-on").length, 2);
  assert.equal(card().classList.contains("is-adjusted"), false);
  assert.equal(resetAll.hidden, true);
});

test("领土变动后经济栏显示估算值与开局对照", async (context) => {
  const doc = render(context, "hoi4_1936", {}, {
    population: 2_000_000, economy: { gdp: 10, civilian_factories: 4, military_factories: 2 }, policies: { press: [0] },
  }, {
    estimateFigures: async () => ({
      changed: true, partial: ["gdp"],
      figures: { population: 1_500_000, gdp: 7.5, civilian_factories: 3.4, military_factories: 0 },
    }),
  });
  await new Promise((resolve) => setTimeout(resolve, 0));
  const economy = doc.querySelector(".cd-economy");
  assert.equal(economy.querySelector("h3").textContent.startsWith("领土变动后的人口与工业"), true);
  const values = economy.querySelectorAll("strong").map((node) => node.textContent);
  assert.deepEqual(values, ["≈ 75", "≈ 3", "≈ 0", "≈ 150"]);
  const notes = economy.querySelectorAll(".cd-figure-note").map((node) => node.textContent);
  assert.deepEqual(notes, ["开局 100 亿美元 · 部分估算", "开局 4", "开局 2", "开局 200 万"]);
});
