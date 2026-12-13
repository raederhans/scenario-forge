import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

import {
  divisionDisplayName, divisionSearchTerms, hqDisplayName, hqSearchTerms,
  stationLabelOverride, withChineseRosterLabels,
} from "../js/core/divisions/names.js";

test("division aliases preserve the source label and its local formation level", () => {
  const names = [
    ["GER", "25. Infanterie-Division", "第25步兵师"],
    ["GER", "Kavallerie-Kommando Insterburg", "因斯特堡骑兵司令部"],
    ["GER", "Grenzschutz-Abschnitts-Kommando 12", "第12边防区司令部"],
    ["POL", "14 Wielkopolska Dywizja Piechoty", "第14步兵师「大波兰」"],
    ["POL", "Brygada KOP Poznań", "波兹南边防旅"],
    ["FRA", "Nice Div. d'Inf. de Forteresse", "尼斯要塞步兵师"],
    ["SOV", "1ya KOVO Tankovaya Gruppa", "KOVO · 第1坦克群"],
    ["TUR", "5. Piyade Tümeni", "第5步兵师"],
    ["ROM", "Brigada 6 de Munte Mixtă", "第6混成山地旅"],
    ["CZE", "1. rychlá divize DAVID", "第1快速师「DAVID」"],
    ["SOV", "1ya 'Moskva' Gvds. Strelk. Div.", "近卫第1步兵师「莫斯科」"],
    ["JAP", "7 'Kuma' Hohei Shidan", "第7步兵师团「熊」"],
    ["JAP", "15 Dokuritsu Konsei Ryodan", "第15独立混成旅团"],
    ["ENG", "51st (Highland) Infantry Division", "第51步兵师「高地」"],
    ["USA", "1st 'Big Red One' Infantry Division", "第1步兵师「大红一师」"],
    ["CHI", "40 Juntuán", "第40军团"],
    ["CHI", "Zhonghua Minguo Lujun Bubing Di 1 Shi", "中华民国陆军第1步兵师"],
    ["PRC", "1 Lie/115 Bubing Shi", "第115步兵师 · Lie 1"],
  ];
  for (const [nationTag, label, alias] of names) {
    const unit = { nationTag, label };
    assert.equal(divisionDisplayName(unit), label);
    assert.equal(divisionDisplayName(unit, "zh"), alias);
    assert.equal(divisionDisplayName(unit, "dual"), `${alias} · ${label}`);
    assert.ok(divisionSearchTerms(unit).includes(alias));
    assert.ok(divisionSearchTerms(unit).includes(label));
  }
  const generated = { label: "3. Infantry", origin: { nameSource: "generated" } };
  assert.equal(divisionDisplayName(generated, "zh"), "第3步兵师");
  assert.equal(divisionDisplayName({ label: "Unknown personal name" }, "zh"), "Unknown personal name");
  assert.ok(divisionSearchTerms({ label: "40 Juntuán" }).includes("40 juntuan"));
});

test("headquarters names retain their national command terminology and searchable commander", () => {
  const headquarters = [
    ["GER", "Heeresgruppe C", "C集团军群"], ["GER", "XVI. Armeekorps (Mot)", "第16摩托化军"],
    ["POL", "Armia Kraków", "克拉科夫集团军"], ["POL", "SGO Narew", "纳雷夫独立作战群"],
    ["CHI", "2nd Army Group", "第2集团军"], ["CHI", "1st Area Army 第一方面軍", "第一方面军"],
    ["CHI", "Wuhan High Command 武漢行營", "武汉行营"], ["SOV", "Ukrainskii Front", "乌克兰方面军"],
  ];
  for (const [nationTag, label, alias] of headquarters) {
    const hq = { nationTag, label };
    assert.equal(hqDisplayName(hq), label);
    assert.equal(hqDisplayName(hq, "zh"), alias);
    assert.equal(hqDisplayName(hq, "dual"), `${alias} · ${label}`);
    assert.ok(hqSearchTerms(hq).includes(alias));
  }
  const hq = { label: "Heeresgruppe C", commander: "Wilhelm Ritter von Leeb" };
  assert.ok(hqSearchTerms(hq).includes("Wilhelm Ritter von Leeb"));
  assert.equal(hqDisplayName({ label: "武汉 行营" }, "zh"), "武汉 行营");
});

test("a manual rename supersedes both the localized alias and duplicate number", () => {
  const original = { label: "VI Corps", labelZh: "第6军", origin: { displayOrdinal: 2 } };
  assert.equal(divisionDisplayName(original, "original"), "VI Corps · #02");
  assert.equal(divisionDisplayName(original, "zh"), "第6军 · #02");
  assert.equal(divisionDisplayName(original, "dual"), "第6军 · VI Corps · #02");
  assert.ok(divisionSearchTerms(original).includes("VI Corps · #02"));
  assert.ok(divisionSearchTerms(original).includes("第6军 · #02"));
  const edited = { ...original, label: "2nd Infantry Division", customLabel: true };
  assert.equal(divisionDisplayName(edited, "dual"), "2nd Infantry Division");
  assert.equal(divisionDisplayName(edited, "zh"), "2nd Infantry Division");
  assert.deepEqual(divisionSearchTerms(edited), ["2nd Infantry Division", "2nd infantry division"]);
});

test("the Chinese station override is limited to the verified Yan'an city feature", () => {
  const unit = { anchor: { featureId: "CN_CITY_17275852B97849821920285" } };
  assert.equal(stationLabelOverride(unit, "zh"), "延安");
  assert.equal(stationLabelOverride(unit, "en"), "");
  assert.equal(stationLabelOverride({ anchor: { featureId: "other-feature" } }, "zh"), "");
  assert.equal(stationLabelOverride({ anchor: null }, "zh"), "");
});

test("preparing localized pack records keeps original names and only adds supported aliases", () => {
  const pack = {
    divisions: [{ label: "VI Corps", origin: { displayOrdinal: 1 } }, { label: "Unknown personal name" }],
    headquarters: [{ label: "Heeresgruppe C", commander: "Wilhelm Ritter von Leeb" }],
  };
  const prepared = withChineseRosterLabels(pack);
  assert.deepEqual(prepared.divisions[0], { ...pack.divisions[0], labelZh: "第6军" });
  assert.deepEqual(prepared.divisions[1], pack.divisions[1]);
  assert.deepEqual(prepared.headquarters[0], { ...pack.headquarters[0], labelZh: "C集团军群" });
  assert.equal(pack.divisions[0].labelZh, undefined);
});

test("checked-in opening rosters include aliases and keep real duplicate source records distinguishable", async () => {
  const readPack = async (name) => JSON.parse(await readFile(
    new URL(`../data/operational_presets/divisions/${name}.json`, import.meta.url), "utf8",
  ));
  const german = (await readPack("hoi4_1939")).headquarters.find(hq => hq.label === "Heeresgruppe C");
  assert.equal(german.labelZh, "C集团军群");
  const china = (await readPack("hoi4_1936.expanded")).divisions.filter(unit =>
    unit.nationTag === "CHI" && unit.label === "40 Juntuán");
  assert.ok(china.length > 1);
  assert.ok(china.every(unit => unit.labelZh === "第40军团"));
  assert.equal(new Set(china.map(unit => divisionDisplayName(unit, "zh"))).size, china.length);
  const tno = (await readPack("tno_1962")).divisions.find(unit => unit.label === "Zhonghua Minguo Lujun Bubing Di 1 Shi");
  assert.equal(tno.labelZh, "中华民国陆军第1步兵师");
});
