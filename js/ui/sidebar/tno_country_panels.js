import { loadTnoInstitutions, loadTnoQuestions, loadTnoRelations } from "../../core/scenario/tno_layers.js";
import { getAllianceOption, getPoliticalIdentity } from "../../core/political_overrides.js";
import { resetCountryPolitical, setCountryEconomicSphere } from "../../core/political_override_commands.js";
import { economicSphereTags, getEconomicSphere, sphereOption } from "../../core/scenario/tno_economic_spheres.js";
import { getScenarioSubjectKindLabel } from "../country_dossier_terms.js";
import { renderTerritorialQuestions } from "./tno_territorial_panel.js";

function node(type, cls, text) {
  const element = document.createElement(type);
  if (cls) element.className = cls;
  if (text) element.textContent = text;
  return element;
}

function button(text, run, cls = "sidebar-action-secondary") {
  const item = node("button", cls, text);
  item.type = "button";
  item.onclick = run;
  return item;
}

function row(label, value) {
  const line = node("div", "tno-line");
  line.append(node("span", "", label), typeof value === "string" ? node("span", "", value) : value);
  return line;
}

function addRoster(body, title, groups, { tag, link, name, resize }) {
  const count = [...groups.values()].reduce((sum, entries) => sum + entries.length, 0);
  if (!count) return;
  const list = node("details", "tno-members");
  list.append(node("summary", "", title + " · " + count));
  list.ontoggle = () => {
    if (list.open && list.childElementCount === 1) {
      for (const [role, codes] of groups) {
        if (role) list.append(node("strong", "tno-label", role));
        const items = node("div", "tno-links");
        for (const code of codes) items.append(code === tag ? node("strong", "", name(code)) : link(code, name(code)));
        list.append(items);
      }
    }
    resize();
  };
  body.append(list);
}

function renderDiplomacy(body, doc, ctx) {
  const { state, tag, tr, text, name, link, zh } = ctx;
  const record = doc.byTag[tag] || {};
  const country = state.scenarioCountriesByTag[tag];
  const identity = getPoliticalIdentity(state, tag);
  const alliance = id => id ? getAllianceOption(state, id).label : tr("未加入", "Unaligned");
  body.append(row(tr("正式阵营", "Formal alliance"), alliance(identity.alliance)));
  if (record.status) {
    const role = text(doc.statuses[record.status]);
    const label = record.bloc === identity.alliance ? role : [alliance(record.bloc), role].join(" · ");
    body.append(row(tr("开局地位", "Opening status"), label));
  }
  if (country.parent_owner_tag) {
    const label = country.subject_kind ? getScenarioSubjectKindLabel(country) : tr("上级政府", "Parent government");
    body.append(row(tr("项目归属", "Scenario ties"), link(country.parent_owner_tag, label + " · " + name(country.parent_owner_tag))));
  }
  if (record.sourceParent) {
    const kind = text(doc.subjectKinds[record.sourceSubjectKind]);
    body.append(row(tr("原作关系", "Source ties"), link(record.sourceParent, [kind, name(record.sourceParent)].filter(Boolean).join(" · "))));
  }
  const bloc = record.bloc || state.scenarioCountriesByTag[tag]?.alliance;
  if (bloc) {
    const groups = new Map();
    for (const [code, entry] of Object.entries(doc.byTag)) {
      if (entry.bloc !== bloc || !entry.status) continue;
      const label = text(doc.statuses[entry.status]);
      if (!groups.has(label)) groups.set(label, []);
      groups.get(label).push(code);
    }
    addRoster(body, tr("开局身份一览", "Opening roles") + " · " + alliance(bloc), groups, ctx);
  }

  const field = node("label", "inspector-form-field");
  field.append(node("span", "inspector-form-label", tr("经济圈", "Economic sphere")));
  const select = node("select", "select-input");
  select.id = "tnoCountrySphere";
  const opening = sphereOption(record.sphere, zh)?.label || tr("未收录", "Unrecorded");
  select.add(new Option(tr("开局 · ", "Opening · ") + opening, ""));
  select.add(new Option(tr("不加入经济圈", "Outside economic spheres"), "none"));
  for (const id of economicSphereTags) select.add(new Option(sphereOption(id, zh).label, id));
  const override = state.politicalOverrides?.[tag]?.sphere;
  select.value = override === null ? "none" : override || "";
  select.onchange = () => {
    if (!select.value) resetCountryPolitical(tag, "sphere");
    else setCountryEconomicSphere(tag, select.value === "none" ? null : select.value);
  };
  field.append(select);
  body.append(field);
  const sphere = getEconomicSphere(state, tag);
  const sources = {
    explicit: tr("原作指定", "Assigned at start"),
    faction: tr("按开局阵营划入", "From opening faction"),
    subject: tr("按开局隶属关系划入", "From opening subject status"),
    inherited: tr("按项目上级推定", "Inferred from scenario parent"),
  };
  if (sphere) {
    const source = override ? tr("项目自定", "Edited") : sources[record.sphereSource];
    body.append(row(source || tr("经济圈", "Sphere"), tag === sphere
      ? tr("本国主导", "Sphere leader") : link(sphere, name(sphere))));
    const members = Object.keys(state.scenarioCountriesByTag).filter(code => getEconomicSphere(state, code) === sphere);
    addRoster(body, tr("同一经济圈", "In this sphere"), new Map([["", members]]), ctx);
  }
  const mode = document.getElementById("politicalDisplayMode");
  if (mode) {
    const toggle = button("", () => {
      if (mode.disabled || ![...mode.options].some(item => item.value === "economic_sphere")) return;
      mode.value = mode.value === "economic_sphere" ? "country" : "economic_sphere";
      mode.dispatchEvent(new Event("change", { bubbles: true }));
      sync();
    });
    const sync = () => {
      toggle.textContent = mode.value === "economic_sphere"
        ? tr("恢复国家地图", "Show country map") : tr("查看经济圈地图", "Show economic spheres");
    };
    toggle.dataset.tnoMap = "sphere";
    sync();
    body.append(toggle);
  }
}

function renderInstitutions(body, record, ctx, memory) {
  const { text, tag, tr, link, locate } = ctx;
  const tabs = node("div", "tno-choices");
  const panel = node("div", "tno-content");
  body.append(tabs, panel);
  function choose(i) {
    memory.set(tag, i);
    const section = record.sections[i];
    [...tabs.children].forEach((tab, j) => tab.setAttribute("aria-pressed", String(i === j)));
    panel.replaceChildren(node("p", "tno-prose", text(section.summary)));
    for (const item of section.rows) {
      const value = text(item.value);
      let target = item.tag ? link(item.tag, value) : value;
      if (item.ids?.length) {
        target = node("div", "tno-links");
        target.append(item.tag ? link(item.tag, value) : node("span", "", value),
          button(tr("定位", "Locate"), () => locate(item.ids, text(item.label), item.bounds), "tno-link"));
      }
      panel.append(row(text(item.label), target));
    }
    const source = node("details", "tno-source");
    source.append(node("summary", "", tr("开局资料依据", "Opening sources")), node("div", "", section.source));
    panel.append(source);
    ctx.resize();
  }
  record.sections.forEach((section, i) => tabs.append(button(text(section.label), () => choose(i), "tno-choice")));
  choose(memory.get(tag) || 0);
}

export function createTnoCountryPanels({ state, host, showToast, getName, selectCountry, canSelect, resize, locate }) {
  const anchor = host?.querySelector("#countryCities");
  if (!anchor) return () => {};
  const institutionalTabs = new Map();
  const questions = new Map();
  const parts = [
    ["diplomacy", loadTnoRelations, "外交与经济圈", "Diplomacy and economic spheres"],
    ["territories", loadTnoQuestions, "特殊领土", "Special territories"],
    ["institutions", loadTnoInstitutions, "政治结构", "Institutions"],
  ].map(([id, load, zh, en]) => {
    const details = node("details", "inspector-form-disclosure tno-country-part");
    details.dataset.tnoPanel = id;
    details.hidden = true;
    const summary = node("summary");
    const body = node("div", "inspector-form-disclosure-body");
    details.append(summary, body);
    anchor.before(details);
    details.ontoggle = resize;
    return { id, load, zh, en, details, summary, body };
  });

  let previous = [], generation = 0;
  return function render(tag) {
    const revision = [tag, state.activeScenarioId, state.activeScenarioManifest, state.currentLanguage,
      state.scenarioCountriesByTag, state.politicalOverrides, state.politicalAlliances, state.countryNameOverrides,
      state.colorRevision, state.visualOverrides, state.scenarioApplyInFlight, state.startupReadonly, state.politicalDisplayMode];
    if (revision.every((value, i) => value === previous[i])) return;
    const changed = previous[0] !== tag || previous[2] !== state.activeScenarioManifest;
    previous = revision;
    const ticket = ++generation;
    const enabled = state.activeScenarioId === "tno_1962" && !!state.scenarioCountriesByTag?.[tag] && !["ATL", "AQ"].includes(tag);
    const zh = state.currentLanguage === "zh";
    const tr = (a, b) => zh ? a : b;
    const text = pair => (zh ? pair?.zh : pair?.en) || pair?.en || "";
    const link = (code, label) => code === tag || !canSelect(code) ? node("span", "", label)
      : button(label, () => selectCountry(code), "tno-link");
    const ctx = { state, tag, tr, text, zh, name: getName, link, canSelect, resize, showToast, node, row, button,
      locate(ids, label, extent) {
        if (!locate(ids, label, extent)) showToast(tr("当前地图未载入这些地块。", "These areas are not loaded."), { tone: "warning" });
      },
    };
    for (const part of parts) {
      const { details, body, summary, id } = part;
      if (changed || !enabled) {
        details.hidden = true;
        body.replaceChildren();
        if (changed && id !== "diplomacy") details.open = false;
      }
      if (!enabled) continue;
      summary.textContent = tr(part.zh, part.en);
      const populate = async () => {
        let doc;
        try {
          doc = await part.load();
        } catch {
          if (ticket !== generation) return;
          details.hidden = false;
          body.replaceChildren(button(tr("载入失败，点击重试", "Load failed. Retry"), populate));
          return;
        }
        if (ticket !== generation || state.activeScenarioId !== "tno_1962" || state.activeScenarioManifest !== revision[2]) return;
        body.replaceChildren();
        if (id === "diplomacy") renderDiplomacy(body, doc, ctx);
        if (id === "institutions" && doc.byTag[tag]) {
          summary.textContent = text(doc.byTag[tag].title);
          renderInstitutions(body, doc.byTag[tag], ctx, institutionalTabs);
        }
        if (id === "territories") {
          const cases = doc.questions.filter(item => item.tags.includes(tag));
          if (cases.length) {
            summary.textContent += " · " + cases.length;
            renderTerritorialQuestions(body, cases, ctx, questions);
          }
        }
        details.hidden = !body.childElementCount;
        resize();
      };
      void populate();
    }
  };
}
