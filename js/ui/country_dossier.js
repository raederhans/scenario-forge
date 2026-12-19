import { createDossierLibrary } from "./country_dossier_library.js";
import { getCountryNameOverride } from "../core/country_name_overrides.js";
import { state } from "../core/state.js";
import { subscribeChanges } from "../core/state/changes.js";
import { callRuntimeHook, on, off, STATE_BUS_EVENTS } from "../core/state/index.js";
import { getDossierHeader, getDossierPartyIdeology, getScenarioSubjectKindLabel } from "./country_dossier_terms.js";
import {
  getCountryProfileImagePath, getEffectivePolicies, getLoadedCountryProfiles, getRulingParty,
  getUnificationFlag, hasOpeningBriefing, loadCountryBriefings, loadCountryLibrary, loadCountryProfiles, setDataImageSource,
} from "../core/country_profiles.js";
import { estimateCountryFigures } from "../core/country_profile_estimates.js";
import {
  canUndoCountryProfileChange, canRedoCountryProfileChange,
  redoCountryPolicyChange, resetCountryPolicyLevel, resetCountryPolicyLevels, setCountryPolicyLevel, undoCountryPolicyChange,
} from "../core/country_profile_override_commands.js";
import { getCityOverrideId } from "../core/city_name_overrides.js";
import { normalizeCountryCodeAlias } from "../core/country_code_aliases.js";
import { resolveDataUrl } from "../core/data_base_url.js";
import { getOwnershipDisplayName, t } from "../core/i18n.js";
import { setUiIcon } from "./components/ui_icons.js";
import { showToast } from "./components/toast.js";
import { keyboardChord } from "./command_palette.js";
import {
  applyDialogContract,
  captureFocusOrigin,
  focusSurface,
  getActiveModal,
  restoreFocusOrigin,
  trapSurfaceTab,
} from "./ui_contract.js";

const POST_LABELS = {
  head_of_state: "Head of State",
  deputy: "Deputy Leader",
  head_of_government: "Head of Government",
  foreign_minister: "Foreign Minister",
  economy_minister: "Economy Minister",
  security_minister: "Security Minister",
  army_chief: "Chief of Army",
  navy_chief: "Chief of Navy",
  air_chief: "Chief of Air Force",
  theorist: "Military Theorist",
  high_command: "High Command",
};
const POLICY_COLUMNS = [["political"], ["social"], ["labour"], ["economy", "military"]];
const POLICY_GROUP_LABELS = {
  political: "Political Rights",
  social: "Society",
  labour: "Labour",
  economy: "Economic Policy",
  military: "Military Policy",
};
const SVG_NS = "http://www.w3.org/2000/svg";
let activeDossier = null;
let dossierRequest = 0;

function el(tag, className = "", text = "") {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text) node.textContent = text;
  return node;
}

function portraitCredits(profile, text, zh) {
  const people = [profile.leader, ...profile.cabinet || [], ...profile.military || []]
    .filter(person => person?.portrait_credits?.length);
  if (!people.length) return null;
  const details = el("details", "cd-archive cd-credits");
  details.appendChild(el("summary", "", zh ? "开局肖像来源与许可" : "Opening portrait credits"));
  const link = (url, caption) => {
    if (!url?.startsWith("https://")) return el("span", "", caption);
    const anchor = el("a", "", caption);
    anchor.href = url;
    anchor.target = "_blank";
    anchor.rel = "noopener noreferrer";
    return anchor;
  };
  for (const person of people) {
    const item = el("div");
    item.appendChild(el("b", "", text(person.name)));
    for (const credit of person.portrait_credits) {
      const line = el("div");
      if (credit.illustration) {
        line.appendChild(link(credit.source, zh ? "绘制肖像 · 参考照片" : "Illustration · reference photo"));
      } else if (credit.license) {
        const kind = credit.emblem ? (zh ? "机构标识" : "Emblem") : (zh ? "照片裁切" : "Cropped photo");
        line.append(kind, " · ", link(credit.source, credit.author), " · ", link(credit.license_url, credit.license));
      } else {
        const mod = credit.source.match(/^workshop\/394360\/(\d+)\//);
        const origin = mod ? `Steam Workshop ${mod[1]}` : (zh ? "剧本素材" : "Scenario asset");
        line.textContent = `${origin} · ${credit.source.split("/").pop()}`;
      }
      item.appendChild(line);
    }
    details.appendChild(item);
  }
  return details;
}

let stylesReady = null;

function loadStyles() {
  stylesReady ??= new Promise((resolve) => {
    const link = el("link");
    link.rel = "stylesheet";
    link.addEventListener("load", resolve);
    link.href = new URL("../../css/components/country-dossier.css", import.meta.url).href;
    document.head.appendChild(link);
  });
  return stylesReady;
}

function formatPopulation(value, zh) {
  if (zh && value >= 1e8) return [(value / 1e8).toFixed(2), "亿"];
  if (zh && value >= 1e5) return [Math.round(value / 1e4).toLocaleString("en"), "万"];
  if (zh) return [value.toLocaleString("en"), "人"];
  return value >= 1e6 ? [(value / 1e6).toFixed(1), "million"] : [value.toLocaleString("en"), ""];
}

// 数据单位是十亿美元，中文按“亿美元”显示。
function formatGdp(value, zh) {
  const digits = (number) => number.toLocaleString("en", { maximumSignificantDigits: number < 1000 ? 3 : 4 });
  return zh ? [digits(value * 10), "亿美元"] : [digits(value), "billion USD"];
}

function createArc(start, share, color, active) {
  const radius = 52;
  const circumference = 2 * Math.PI * radius;
  const circle = document.createElementNS(SVG_NS, "circle");
  const length = Math.max(0.6, circumference * share - 2);
  for (const [name, value] of Object.entries({
    r: radius, fill: "none", stroke: color, "stroke-width": active ? 18 : 13,
    "stroke-dasharray": `${length} ${circumference}`, "stroke-dashoffset": -circumference * start,
  })) circle.setAttribute(name, value);
  return circle;
}

function formatFactories(value) {
  return String(Math.round(value));
}

const FIGURE_FORMATS = {
  population: (value, zh) => formatPopulation(Math.round(value), zh),
  gdp: (value, zh) => formatGdp(value, zh),
  civilian_factories: (value) => [formatFactories(value), ""],
  military_factories: (value) => [formatFactories(value), ""],
};

function openingDate(asOf, zh) {
  const date = new Intl.DateTimeFormat(zh ? "zh-CN" : "en", { dateStyle: "long", timeZone: "UTC" }).format(new Date(asOf));
  return el("small", "cd-opening-date", t("Opening situation, {date}", "ui", { date }));
}

function placeButton(label, place, locate) {
  const button = el("button", "cd-locate", label);
  button.type = "button";
  button.title = t("Locate {name} on the map", "ui", { name: place.name });
  button.setAttribute("aria-label", button.title);
  button.addEventListener("click", () => locate(place));
  return button;
}

function appendPlaces(parent, places, text, locate) {
  if (!places?.length) return;
  const row = el("div", "cd-places");
  row.appendChild(el("small", "", locate ? t("Locate on Map", "ui") : t("Key locations", "ui")));
  for (const place of places) {
    const name = text(place);
    const valid = Number.isFinite(place.lon) && Number.isFinite(place.lat);
    row.appendChild(locate && valid ? placeButton(name, { ...place, name }, locate) : el("span", "", name));
  }
  parent.appendChild(row);
}

function createBriefingView(briefing, zh, locate, retry) {
  const section = el("section", "cd-body cd-page cd-briefing");
  const text = pair => pair?.[zh ? "zh" : "en"] || pair?.en;
  if (!briefing.record) {
    const again = el("button", "btn--secondary btn--sm", t("Retry", "ui"));
    again.type = "button";
    again.addEventListener("click", async () => {
      again.disabled = true;
      try { await retry(); } finally { again.disabled = false; }
    });
    section.append(el("p", "cd-opening-summary", t("The opening briefing could not be loaded.", "ui")), again);
    return section;
  }
  const { heading, body, places } = briefing.record;
  section.append(openingDate(briefing.asOf, zh), el("h3", "", text(heading)), el("p", "cd-opening-summary", text(body)));
  appendPlaces(section, places, text, locate);
  return section;
}

function createDossierView({ scenarioId, doc, profile, zh, currentIdeology, editor, readOnly, code, library, initialTab, locate, reading }) {
  const text = (value) => value?.[zh ? "zh" : "en"] || value?.en || value?.zh || "";
  const tr = (key) => t(key, "ui");
  const currentPolicies = () => editor?.getPolicies() || profile.policies;

  const icon = (index, className = "cd-icon") => {
    const node = el("span", className);
    if (!Number.isInteger(index)) return node;
    const { columns, count } = doc.icon_sheet;
    const rows = Math.ceil(count / columns);
    const sheet = resolveDataUrl(getCountryProfileImagePath(scenarioId, "icons"));
    const glyph = el("i");
    glyph.style.backgroundImage = `url("${sheet}")`;
    glyph.style.backgroundSize = `${columns * 100}% ${rows * 100}%`;
    glyph.style.backgroundPosition =
      `${(index % columns) / (columns - 1) * 100}% ${Math.floor(index / columns) / Math.max(1, rows - 1) * 100}%`;
    node.appendChild(glyph);
    return node;
  };

  const image = (imageId, className = "") => {
    const node = el("img", className);
    node.alt = "";
    node.decoding = "async";
    setDataImageSource(node, getCountryProfileImagePath(scenarioId, imageId));
    return node;
  };

  const panel = (title, className = "") => {
    const node = el("section", `cd-panel ${className}`.trim());
    if (title) node.appendChild(el("h3", "", tr(title)));
    return node;
  };

  const parties = () => {
    const node = panel("Party Support", "cd-parties");
    if (currentIdeology && profile.ideology && currentIdeology.id !== profile.ideology.replace(/_[123]$/, "")) {
      node.firstChild.appendChild(el("span", "cd-note",
        t("Opening political forces; the current government is now {name}", "ui", { name: currentIdeology.label })));
    }
    if (profile.parties_basis) node.firstChild.appendChild(el("small", "cd-note cd-note-line", text(profile.parties_basis.text)));
    const body = el("div", "cd-parties-body");
    const chart = el("div", "cd-donut");
    const svg = document.createElementNS(SVG_NS, "svg");
    svg.setAttribute("viewBox", "-64 -64 128 128");
    svg.setAttribute("aria-hidden", "true");
    const list = el("ul");
    const sorted = [...profile.parties].sort((a, b) => b.share - a.share);
    const total = sorted.reduce((sum, party) => sum + party.share, 0);
    const rulingParty = getRulingParty(profile);
    let start = 0;
    sorted.forEach((party) => {
      const ideology = getDossierPartyIdeology(party.ideology, doc.ideologies[party.ideology], zh);
      const active = party === rulingParty;
      if (party.share) svg.appendChild(createArc(start, party.share / total, ideology.color, active));
      start += party.share / total;
      const row = el("li", active ? "is-ruling" : "");
      const mark = el("b");
      mark.style.background = ideology.color;
      const copy = el("span", "", text(party.name));
      const label = party.subtype ? text(doc.party_subtypes[party.subtype].name) : ideology.label;
      copy.appendChild(el("small", "", [label, active && tr("In power")].filter(Boolean).join(" · ")));
      row.append(mark, copy, el("em", "", party.share ? `${Number(party.share.toFixed(1))}%` : ""));
      list.appendChild(row);
    });
    chart.append(svg, icon(doc.ideologies[profile.ideology]?.icon, "cd-donut-icon"));
    body.append(chart, list);
    node.appendChild(body);
    return node;
  };

  // estimate 为 null 时显示开局值；领土变动后显示估算值，并附开局值对照。
  const economy = (estimate = null) => {
    const changed = !!estimate?.changed;
    const node = panel(changed ? "Population and industry after territorial changes" : "Opening population and industry",
      "cd-economy");
    if (changed) {
      node.classList.add("is-estimated");
      node.firstChild.appendChild(el("small", "cd-note cd-note-line",
        tr("Estimated from territorial changes: transferred land keeps its former owner's per-capita level.")));
    }
    const { type, subtype, gdp_estimated: gdpEstimated } = profile.economy || {};
    const item = (label, value, unit = "") => {
      const box = el("div");
      box.append(el("small", "", tr(label)), value);
      if (unit) box.append(` ${unit}`);
      node.appendChild(box);
      return box;
    };
    if (type) {
      const box = item("Economic System", text(type));
      if (subtype) box.appendChild(el("small", "", text(subtype)));
    }
    const opening = {
      gdp: profile.economy?.gdp, civilian_factories: profile.economy?.civilian_factories,
      military_factories: profile.economy?.military_factories, population: profile.population,
    };
    const figure = (key, label) => {
      const base = opening[key];
      const current = changed ? estimate.figures[key] : base;
      if (current === null || current === undefined) return;
      if (!changed && !current && !key.endsWith("factories")) return;
      const [value, unit] = FIGURE_FORMATS[key](current, zh);
      const approximate = changed || (key === "gdp" && gdpEstimated);
      const box = item(label, el("strong", "", `${approximate ? "≈ " : ""}${value}`), unit);
      if (!changed) return;
      const notes = [];
      if (typeof base === "number") notes.push(t("Opening {value}", "ui", { value: FIGURE_FORMATS[key](base, zh).join(" ").trim() }));
      if (estimate.partial.includes(key)) notes.push(tr("partly estimated"));
      if (notes.length) box.appendChild(el("small", "cd-figure-note", notes.join(" · ")));
    };
    figure("gdp", "GDP");
    figure("civilian_factories", "Civilian Factories");
    figure("military_factories", "Military Factories");
    figure("population", "Population");
    return node;
  };

  const people = (title, members) => {
    const node = panel(title);
    const grid = el("div", "cd-people");
    members.forEach((member) => {
      const card = el("div");
      const copy = el("span");
      copy.append(el("small", "", tr(POST_LABELS[member.post])), text(member.name));
      card.append(member.portrait ? image(member.portrait) : el("span", "cd-no-portrait", "?"), copy);
      grid.appendChild(card);
    });
    node.appendChild(grid);
    return node;
  };

  const source = profile.policies_source;
  const inferred = source?.kind === "manual" ? source.inferred : undefined;
  const button = (className, iconText, label, action) => {
    const node = el("button", className, iconText);
    node.type = "button";
    node.dataset.action = action;
    node.setAttribute("aria-label", label);
    node.title = label;
    return node;
  };

  // 档位调整按钮：一次移动一档；国家发展连续点亮，政策只亮当前位置。
  const controls = (category, position, optionCount) => {
    const categoryName = text(doc.policies[category].name);
    const wrap = el("span", "cd-adjust");
    const previous = button("cd-step", "‹", t("Previous level: {name}", "ui", { name: categoryName }), "previous");
    const next = button("cd-step", "›", t("Next level: {name}", "ui", { name: categoryName }), "next");
    previous.disabled = position <= 0;
    next.disabled = position >= optionCount - 1;
    previous.addEventListener("click", () => editor.step(category, -1));
    next.addEventListener("click", () => editor.step(category, 1));
    wrap.append(previous, next);
    if (editor.isAdjusted(category)) {
      const reset = button("cd-step cd-reset", "↺", t("Restore opening level: {name}", "ui", { name: categoryName }), "reset");
      reset.addEventListener("click", () => editor.reset(category));
      wrap.appendChild(reset);
    }
    return wrap;
  };

  const policyCards = new Map();

  const policy = (category, filled = false) => {
    const [position, effectiveness] = currentPolicies()[category];
    const { name, options } = doc.policies[category];
    const card = el("div", "cd-policy");
    card.dataset.category = category;
    if (inferred?.includes(category)) card.classList.add("is-inferred");
    const adjusted = !!editor?.isAdjusted(category);
    if (adjusted) card.classList.add("is-adjusted");
    const copy = el("span", "cd-policy-copy");
    const steps = el("span", "cd-steps");
    options.forEach((_, index) => steps.appendChild(el("i", (filled ? index <= position : index === position) ? "is-on" : "")));
    const label = el("small", "", text(name));
    if (adjusted) label.appendChild(el("b", "cd-adjusted-mark", tr("Adjusted")));
    if (editor?.set && !readOnly && options.length > 1) {
      const select = el("select", "cd-policy-select");
      select.dataset.action = "select";
      select.setAttribute("aria-label", text(name));
      options.forEach((entry, index) => {
        const option = el("option", "", text(entry.name));
        option.value = String(index);
        select.appendChild(option);
      });
      select.value = String(position);
      select.addEventListener("change", () => editor.set(category, Number(select.value)));
      copy.append(label, select, steps);
    } else copy.append(label, text(options[position].name), steps);
    card.append(icon(options[position].icon), copy);
    if (effectiveness !== undefined && !filled) {
      const enforcement = typeof effectiveness === "string" ? text(doc.enforcement[effectiveness]) : `${effectiveness}%`;
      card.appendChild(el("em", "", enforcement));
    }
    if (editor && !readOnly && options.length > 1) card.appendChild(controls(category, position, options.length));
    card.title = options.map((option) => text(option.name)).join(" / ");
    policyCards.set(category, { card, filled });
    return card;
  };

  const adopted = (group) => doc.policy_groups[group].filter((category) => profile.policies[category]);

  const resetAllButtons = [];
  // 放在标题旁而不是标题里，标题的可访问名称保持干净。
  const resetAll = (header) => {
    if (!editor || readOnly) return;
    const node = button("cd-reset-all", tr("Restore all opening levels"), tr("Restore all opening levels"), "reset-all");
    node.hidden = !editor.hasAdjustments();
    node.addEventListener("click", () => editor.resetAll());
    header.after(node);
    resetAllButtons.push(node);
  };

  const policyRow = (title, group, filled) => {
    const node = panel(title);
    resetAll(node.firstChild);
    const grid = el("div", "cd-development");
    adopted(group).forEach((category) => grid.appendChild(policy(category, filled)));
    node.appendChild(grid);
    return node;
  };

  const policies = () => {
    const node = panel("Policies");
    resetAll(node.firstChild);
    // 现代剧本只有档位，没有执行度。
    const hasPercent = Object.values(profile.policies || {}).some((levels) => typeof levels?.[1] === "number");
    node.firstChild.appendChild(el("span", "cd-note", tr(doc.enforcement
      ? "Marks show the option's position; the label shows how far it is enforced."
      : hasPercent ? "Marks show the option's position; percentages show enforcement."
        : "Marks show the option's position.")));
    if (source?.kind === "archetype" || inferred?.length) {
      const name = text(doc.archetypes[source.archetype].name);
      const note = inferred?.length
        ? "Policies not written individually are inferred from regime type: {name}; they are outlined with dashed borders."
        : "Inferred from regime type: {name}";
      node.firstChild.appendChild(el("small", "cd-note cd-note-line", t(note, "ui", { name })));
    }
    const columns = el("div", "cd-policy-columns");
    POLICY_COLUMNS.forEach((groups) => {
      const column = el("div");
      groups.forEach((group) => {
        const section = el("details", "cd-policy-group");
        section.open = !globalThis.matchMedia("(max-width: 820px)").matches;
        section.appendChild(el("summary", "", tr(POLICY_GROUP_LABELS[group])));
        adopted(group).forEach((category) => section.appendChild(policy(category)));
        column.appendChild(section);
      });
      columns.appendChild(column);
    });
    node.appendChild(columns);
    return node;
  };

  const body = el("div", "cd-body");
  const tabs = el("div", "cd-tabs");
  const nav = el("div", "cd-nav");
  nav.setAttribute("role", "tablist");
  nav.setAttribute("aria-label", tr("Country details"));
  tabs.appendChild(nav);
  const pages = new Map();
  let activeTab;
  function navigate(key, focus = true) {
    if (!pages.has(key)) key = "overview";
    activeTab = key;
    for (const [id, { tab, page }] of pages) {
      tab.setAttribute("aria-selected", String(id === key));
      tab.tabIndex = id === key ? 0 : -1;
      page.hidden = id !== key;
    }
    body.scrollTop = 0;
    if (focus) pages.get(key).tab.focus({ preventScroll: true });
  }
  const addTab = (id, title) => {
    const tab = el("button", "cd-tab", title);
    tab.type = "button";
    tab.id = `cd-tab-${id}`;
    tab.dataset.tab = id;
    tab.setAttribute("role", "tab");
    const page = el("section", "cd-page");
    page.id = `cd-page-${id}`;
    page.setAttribute("role", "tabpanel");
    page.setAttribute("aria-labelledby", tab.id);
    tab.setAttribute("aria-controls", page.id);
    tab.addEventListener("click", () => navigate(id));
    tab.addEventListener("keydown", event => {
      const keys = [...pages.keys()];
      const index = keys.indexOf(id);
      const next = { ArrowRight: index + 1, ArrowLeft: index - 1, Home: 0, End: keys.length - 1 }[event.key];
      if (Number.isInteger(next)) {
        event.preventDefault();
        navigate(keys[(next + keys.length) % keys.length]);
      }
    });
    pages.set(id, { tab, page });
    nav.appendChild(tab);
    body.appendChild(page);
    return page;
  };
  const overview = addTab("overview", zh ? "概览" : "Overview");
  const officials = addTab("people", zh ? "人物与内阁" : "People & cabinet");
  const spiritTab = addTab("spirits", tr("National Spirits"));
  const policyTab = profile.policies ? addTab("policies", tr("Policies")) : null;
  const libraryView = createDossierLibrary({ el, text, image, panel, profile, doc, code, library, zh,
    readOnly, getOverrides: () => state.countryProfileOverrides, navigate });
  const historyButtons = [];
  if (editor && !readOnly && code) {
    for (const [kind, symbol, caption, available] of [
      ["undo", "↶", zh ? "撤销" : "Undo", canUndoCountryProfileChange],
      ["redo", "↷", zh ? "重做" : "Redo", canRedoCountryProfileChange],
    ]) {
      const control = button("cd-action cd-history", symbol, caption, kind);
      control.addEventListener("click", () => editor[kind]());
      control.disabled = !available();
      historyButtons.push({ control, available });
      tabs.appendChild(control);
    }
  }
  const top = el("div", "cd-top");
  top.appendChild(libraryView.leaderCard);
  if (profile.parties) top.appendChild(parties());
  // 开局没有经济数据的国家先放一个隐藏占位，获得有数据的领土后在同一位置换成经济栏。
  const economySlot = (estimate = null) => {
    const shown = profile.economy || profile.population
      || (estimate?.changed && Object.values(estimate.figures).some((value) => typeof value === "number"));
    if (shown) return economy(estimate);
    const placeholder = el("section", "cd-economy");
    placeholder.hidden = true;
    return placeholder;
  };
  let economyPanel = economySlot();
  top.appendChild(economyPanel);
  top.style.setProperty("--cd-top", profile.parties ? "196px minmax(0, 1fr) 232px" : "196px minmax(0, 1fr)");
  overview.appendChild(openingDate(doc.as_of, zh));
  const story = library?.stories?.[code];
  const lead = text(profile.summary) || text(story?.intro);
  if (lead) overview.appendChild(el("p", "cd-opening-summary", lead));
  const chapters = (story?.chapters || []).filter(item => text(item?.title) && text(item?.body));
  let archive;
  let chapter = 0;
  if (text(profile.summary) && text(story?.intro)) {
    chapters.unshift({ title: { zh: "局势与背景", en: "The situation at home" }, body: story.intro });
  }
  if (chapters.length) {
    archive = el("details", "cd-archive");
    archive.open = !!reading?.expanded;
    const count = chapters.length;
    const caption = zh ? (count > 1 ? `阅读国家背景 · ${count} 篇` : "阅读国家背景")
      : (count > 1 ? `Read country background · ${count} chapters` : "Read country background");
    archive.appendChild(el("summary", "", caption));
    const article = el("article", "cd-prose", text(chapters[0].body));
    if (count > 1) {
      const controls = el("div", "cd-chapters");
      const picker = el("select", "cd-chapter-picker");
      picker.setAttribute("aria-label", zh ? "选择章节" : "Choose a chapter");
      chapters.forEach((item, i) => {
        const option = el("option", "", `${i + 1} · ${text(item.title)}`);
        option.value = String(i);
        picker.appendChild(option);
      });
      const previous = button("cd-action", "‹", zh ? "上一篇" : "Previous chapter", "previous");
      const next = button("cd-action", "›", zh ? "下一篇" : "Next chapter", "next");
      const show = index => {
        chapter = index;
        picker.value = String(index);
        previous.disabled = index === 0;
        next.disabled = index === count - 1;
        article.textContent = text(chapters[index].body);
      };
      picker.addEventListener("change", () => show(Number(picker.value)));
      previous.addEventListener("click", () => show(Number(picker.value) - 1));
      next.addEventListener("click", () => show(Number(picker.value) + 1));
      controls.append(previous, picker, next);
      archive.appendChild(controls);
      show(reading?.chapter >= 0 && reading.chapter < count ? reading.chapter : 0);
    }
    archive.appendChild(article);
    overview.appendChild(archive);
  }
  appendPlaces(overview, story?.places, text, locate);
  overview.append(top, libraryView.summary);
  officials.appendChild(libraryView.roster);
  spiritTab.appendChild(libraryView.spiritPage);
  const staff = [["Cabinet", profile.cabinet], ["Armed Forces", profile.military]].filter(([, members]) => members);
  if (staff.length) {
    const stacked = staff.length === 1 || staff.some(([, members]) => members.length > 4);
    const row = el("div", `cd-staff${stacked ? " is-single" : ""}`);
    staff.forEach(([title, members]) => row.appendChild(people(title, members)));
    officials.appendChild(row);
  }
  const credits = portraitCredits(profile, text, zh);
  if (credits) officials.appendChild(credits);
  if (policyTab && doc.policy_groups.laws) policyTab.append(policyRow("Policies", "laws", false));
  else if (profile.policies) {
    if (!doc.enforcement || adopted("development").length) policyTab.appendChild(policyRow("National Development", "development", true));
    policyTab.appendChild(policies());
  }

  // 就地替换政策卡，保留分组展开状态、滚动位置和按钮焦点。
  navigate(initialTab, false);
  const refresh = () => {
    libraryView.refresh();
    for (const { control, available } of historyButtons) control.disabled = !available();
    const focused = globalThis.document?.activeElement;
    for (const [category, { card, filled }] of [...policyCards]) {
      if (!card.isConnected) continue;
      const action = card.contains?.(focused) ? focused.dataset?.action : "";
      const next = policy(category, filled);
      card.replaceWith(next);
      if (action) {
        const target = next.querySelector(`[data-action="${action}"]`);
        (target && !target.disabled ? target : next.querySelector("button:not([disabled])"))?.focus();
      }
    }
    const adjusted = !!editor?.hasAdjustments();
    resetAllButtons.forEach((node) => { node.hidden = !adjusted; });
  };

  const setEstimate = (estimate) => {
    if (!economyPanel?.isConnected) return;
    const next = economySlot(estimate);
    economyPanel.replaceWith(next);
    economyPanel = next;
  };

  return { body, tabs, refresh, setEstimate, currentTab: () => activeTab,
    position: () => ({ expanded: !!archive?.open, chapter, scroll: body.scrollTop }) };
}

function getRings(geometry) {
  if (geometry.type === "Polygon") return geometry.coordinates;
  if (geometry.type === "MultiPolygon") return geometry.coordinates.flat();
  return [];
}

// 几何的经纬范围是否伸进以 center 为圆心的视野。
function isInView(geometry, [lon, lat], radius) {
  let [west, south, east, north] = [180, 90, -180, -90];
  getRings(geometry).forEach((ring) => ring.forEach(([x, y]) => {
    const offset = ((x - lon + 540) % 360) - 180;
    west = Math.min(west, offset);
    east = Math.max(east, offset);
    south = Math.min(south, y);
    north = Math.max(north, y);
  }));
  const nearest = [Math.max(west, Math.min(0, east)), Math.max(south, Math.min(lat, north))];
  return globalThis.d3.geoDistance([0, lat], nearest) < radius;
}

// 标题背景：以该国为中心重画当前地图上的疆域，邻国只作暗色衬底。
function drawTerritory(canvas, { features, owned, color }) {
  const { d3 } = globalThis;
  const territory = { type: "FeatureCollection", features: owned };
  const ratio = Math.min(2, globalThis.devicePixelRatio || 1);
  const width = canvas.clientWidth;
  const height = canvas.clientHeight;
  if (!owned.length || !width || !height || !d3) return;
  canvas.width = width * ratio;
  canvas.height = height * ratio;
  const context = canvas.getContext("2d");
  if (!context) return;
  context.scale(ratio, ratio);
  const center = d3.geoCentroid(territory);
  if (!center.every(Number.isFinite)) return;
  const projection = d3.geoAzimuthalEqualArea().rotate([-center[0], -center[1]])
    .fitExtent([[width * 0.56, 14], [width * 0.96, height - 14]], territory);
  const scale = projection.scale();
  if (!Number.isFinite(scale) || scale <= 0) return;
  const [originX, originY] = projection(center);
  // 半个像素以内的细节在缩略图上看不出来；投影对侧的地块会被拉成环，不画。
  const tolerance = 30 / scale;
  const farSide = scale * 1.9;
  const drawLand = (items, fill) => {
    context.beginPath();
    items.forEach(({ geometry }) => getRings(geometry).forEach((ring) => {
      let last = null;
      const points = ring.filter((point) => {
        if (last && Math.abs(point[0] - last[0]) < tolerance && Math.abs(point[1] - last[1]) < tolerance) return false;
        last = point;
        return true;
      }).map((point) => projection(point));
      if (!points.length || points.some(([x, y]) => Math.hypot(x - originX, y - originY) > farSide)) return;
      // 子路径上万时 closePath 极慢，直接连回起点。
      context.moveTo(...points.at(-1));
      points.forEach(([x, y]) => context.lineTo(x, y));
    }));
    context.fillStyle = fill;
    context.fill();
    context.strokeStyle = fill;
    context.lineWidth = 0.9;
    context.stroke();
  };
  context.beginPath();
  d3.geoPath(projection, context)(d3.geoGraticule10());
  context.strokeStyle = "rgba(200, 165, 106, .22)";
  context.lineWidth = 0.7;
  context.stroke();
  const ownedSet = new Set(owned);
  drawLand(features.filter((feature) => !ownedSet.has(feature) && isInView(feature.geometry, center, width / scale)), "#36433f");
  drawLand(owned, color);
}

function getCapitalPlace(code) {
  const override = state.capitalOverrides?.[code];
  if (override?.cityId === null) return null;
  const cities = callRuntimeHook(state, "getEffectiveCityCollectionFn")?.features || [];
  const capital = cities.find(feature => override
    ? getCityOverrideId(feature) === override.cityId
    : feature.properties?.__city_capital_tags?.includes(code));
  if (!capital) return null;
  const id = getCityOverrideId(capital);
  const props = capital.properties;
  const language = state.currentLanguage === "zh" ? "zh" : "en";
  const name = state.cityNameOverrides?.[id]?.[language] || props.__city_display_name_override?.[language]
    || props.__city_locale?.[language] || props[`label_${language}`] || props[`name_${language}`] || props.name || id;
  const [lon, lat] = capital.geometry?.type === "Point" ? capital.geometry.coordinates : [];
  return { name, lon, lat };
}

function getCountryTerritory(code) {
  const features = [];
  const owned = [];
  for (const [id, feature] of state.landIndex || []) {
    if (feature?.geometry?.type !== "Polygon" && feature?.geometry?.type !== "MultiPolygon") continue;
    features.push(feature);
    if (callRuntimeHook(state, "resolveBorderIdentityFn", id, feature) === code) owned.push(feature);
  }
  return { features, owned };
}

function getDossierPolicyEditor(code, doc, profile) {

  const opening = getEffectivePolicies(profile, {}, code, doc);
  const getPolicies = () => getEffectivePolicies(profile, state.countryProfileOverrides, code, doc);
  return {
    getPolicies,
    isAdjusted: category => getPolicies()[category]?.[0] !== opening[category]?.[0],
    hasAdjustments: () => Object.entries(getPolicies()).some(([category, value]) => value[0] !== opening[category]?.[0]),
    set: (category, position) => setCountryPolicyLevel(code, category, position),
    step(category, delta) {
      const position = getPolicies()[category]?.[0];
      if (Number.isInteger(position)) setCountryPolicyLevel(code, category, position + delta);
    },
    reset: category => resetCountryPolicyLevel(code, category),
    resetAll: () => resetCountryPolicyLevels(code),
    undo: undoCountryPolicyChange,
    redo: redoCountryPolicyChange,
  };
}

/** Opens the same dossier from a map hit or the inspector. A supplied host must be an open dialog. */
export async function openCountryDossierForCode(rawCode, options = {}) {
  const code = /^color:#[0-9a-f]{6}$/i.test(rawCode) ? rawCode.toLowerCase() : normalizeCountryCodeAlias(rawCode);
  if (!code) return null;
  const { host, trigger, signal, isCurrent, readOnly = !!host } = options;
  const canOpen = () => !signal?.aborted && (!host || (host.open && host.isConnected))
    && (!options.replaceDialog || activeDossier?.dialog === options.replaceDialog) && (!isCurrent || isCurrent());
  if (!canOpen()) return null;
  const request = ++dossierRequest;
  const { activeScenarioId: scenarioId, projectFileBinding, sceneGeneration } = state;
  const stillCurrent = () => request === dossierRequest && canOpen() && scenarioId === state.activeScenarioId
    && projectFileBinding === state.projectFileBinding && sceneGeneration === state.sceneGeneration;
  const doc = getLoadedCountryProfiles(scenarioId) || await loadCountryProfiles(scenarioId);
  if (!stillCurrent()) return null;
  const profile = doc?.countries?.[code] || null;
  const hasBriefing = !profile && hasOpeningBriefing(state, code);
  const briefings = hasBriefing ? await loadCountryBriefings(scenarioId) : null;
  const briefing = hasBriefing ? { record: briefings?.countries[code], asOf: briefings?.asOf } : null;
  const library = profile ? await loadCountryLibrary(scenarioId) : null;
  if (!stillCurrent()) return null;
  const country = state.scenarioCountriesByTag?.[code];
  const localized = library?.stories?.[code]?.name?.[state.currentLanguage];
  const name = (typeof options.name === "function" ? options.name(localized) : options.name)
    || getCountryNameOverride(state, code) || localized || getOwnershipDisplayName(code);
  const flagUrl = options.flagUrl || getUnificationFlag(state, code) || getCountryProfileImagePath(scenarioId, profile?.flag);
  const rawColor = options.color || state.sovereignBaseColors?.[code] || state.countryPalette?.[code] || country?.color_hex
    || (code.startsWith("color:") && code.slice(6)) || "#9daaaa";
  const lightColor = globalThis.d3?.hcl(rawColor);
  if (lightColor) lightColor.l = Math.max(lightColor.l, 50);
  const capital = typeof options.capitalName === "function" ? options.capitalName() : options.capitalName;
  const capitalPlace = !briefing && !capital ? getCapitalPlace(code) : null;
  const header = getDossierHeader(state, code, capital || capitalPlace?.name, {
    briefing: hasBriefing, kind: briefing?.record?.kind?.[state.currentLanguage],
  });
  if (!profile) {
    header.facts.unshift(code);
    if (country?.subject_kind && country.parent_owner_tag) {
      header.facts.push(getScenarioSubjectKindLabel({ ...country, code }, getOwnershipDisplayName(country.parent_owner_tag)));
    }
  }
  return openCountryDossier({
    scenarioId, doc, profile, name, flagUrl, host, trigger, signal, readOnly, code, library, initialTab: options.initialTab,
    zh: state.currentLanguage === "zh", color: lightColor?.formatHex() || rawColor,
    ...header, briefing, capitalPlace, reading: options.reading,
    reopen: (initialTab, replaceDialog) => openCountryDossierForCode(code, { ...options, initialTab, replaceDialog }),
    getTerritory: options.getTerritory || (() => getCountryTerritory(code)),
    editor: profile ? getDossierPolicyEditor(code, doc, profile) : null,
    estimateFigures: profile ? () => estimateCountryFigures(state, { scenarioId, doc, code }) : null,
  });
}

export function openCountryDossier({
  scenarioId, doc, profile, zh, name, color, flagUrl, facts, currentIdeology, reopen, getTerritory, briefing, capitalFact, capitalPlace, reading,
  editor = null, estimateFigures = null, host = null, trigger = null, signal, readOnly = !!host, code, library, initialTab,
}) {
  if (signal?.aborted || (host && (!host.open || !host.isConnected))) return null;
  activeDossier?.close();
  document.querySelector("[data-dossier-return]")?.dismiss?.();
  const styled = loadStyles();
  const previouslyFocused = trigger || captureFocusOrigin(document);
  const overlay = el(host ? "dialog" : "div", "country-dossier-overlay");
  const dialog = el("div", "country-dossier");
  if (briefing) dialog.classList.add("cd-briefing-dialog");
  const modal = host ? overlay : dialog;
  // A dossier hosted by the globe must not navigate the flat map underneath it.
  const projectBinding = state.projectFileBinding;
  const manifest = state.activeScenarioManifest;
  const generation = state.sceneGeneration;
  const sameMap = () => state.activeScenarioId === scenarioId && !state.scenarioApplyInFlight
    && state.activeScenarioManifest === manifest && state.projectFileBinding === projectBinding
    && state.sceneGeneration === generation;
  const locate = host ? null : async ({ lon, lat, name: placeName }) => {
    const { focusGeoBounds } = await import("../core/map_renderer/public.js");
    if (activeDossier?.dialog !== dialog || !sameMap()) return;
    if (!focusGeoBounds([lon, lat, lon, lat], {
      geometry: { type: "Point", coordinates: [lon, lat] }, animate: true, maxScale: 12,
    })) return;
    const position = view?.position();
    const initialTab = view?.currentTab();
    close();
    const toast = showToast(placeName, {
      duration: 15000, actionLabel: t("Back to dossier", "ui"),
      onAction: () => openCountryDossierForCode(code, {
        trigger: document.getElementById("mapContainer"), initialTab, reading: position,
        isCurrent: () => sameMap() && !getActiveModal(),
      }),
    });
    if (toast) toast.dataset.dossierReturn = code;
  };
  dialog.style.setProperty("--cd-nation", color);
  applyDialogContract(modal, { labelledBy: "countryDossierTitle" });

  const header = el("header", "cd-header");
  const map = el("canvas", "cd-map");
  map.setAttribute("aria-hidden", "true");
  const copy = el("div", "cd-heading");
  const title = el("h2", "", name);
  title.id = "countryDossierTitle";
  const chips = el("div", "cd-facts");
  const mapCapital = locate && Number.isFinite(capitalPlace?.lon) && Number.isFinite(capitalPlace?.lat);
  facts.forEach(fact => chips.appendChild(mapCapital && fact === capitalFact
    ? placeButton(fact, capitalPlace, locate) : el("span", "", fact)));
  copy.append(title, chips);
  header.appendChild(map);
  if (flagUrl) {
    const flag = el("img", "cd-flag");
    flag.alt = "";
    setDataImageSource(flag, flagUrl);
    header.appendChild(flag);
  }
  const closeButton = el("button", "cd-close");
  closeButton.type = "button";
  closeButton.setAttribute("aria-label", t("Close", "ui"));
  setUiIcon(closeButton, "close");
  header.append(copy, closeButton);
  const view = profile ? createDossierView({ scenarioId, doc, profile, zh, currentIdeology, editor, readOnly, code, library, initialTab, locate, reading }) : null;
  dialog.appendChild(header);
  if (view) dialog.append(view.tabs, view.body);
  if (briefing) dialog.appendChild(createBriefingView(briefing, zh, locate, () => reopen?.(null, dialog)));
  overlay.appendChild(dialog);
  (host || document.body).appendChild(overlay);

  // 估算是异步的：只采用本弹窗最近一次请求的结果。
  let estimateRequest = 0;
  const refreshEstimate = () => {
    if (!estimateFigures || !view) return;
    const request = ++estimateRequest;
    Promise.resolve(estimateFigures()).then((estimate) => {
      if (request === estimateRequest && activeDossier?.dialog === dialog) view.setEstimate(estimate);
    }).catch((error) => console.warn("[country-dossier] Territory estimate failed.", error));
  };
  let refreshQueued = false;
  const unsubscribe = subscribeChanges(({ reason, domains }) => {
    if (reason === "history-clear" && state.projectFileBinding !== projectBinding) {
      close();
      return;
    }
    if (!domains?.includes("inspector") || refreshQueued) return;
    // 同一轮里的多次变更合并到下一帧处理。
    refreshQueued = true;
    globalThis.requestAnimationFrame(() => {
      refreshQueued = false;
      if (activeDossier?.dialog !== dialog) return;
      view?.refresh();
      refreshEstimate();
    });
  });
  const refreshContext = () => {
    if (state.activeScenarioId !== scenarioId) close();
    else if ((state.currentLanguage === "zh") !== zh) {
      close();
      reopen?.(view?.currentTab());
    }
  };
  on(STATE_BUS_EVENTS.RENDER_COUNTRY_LIST, refreshContext);
  const drawMap = () => dialog.isConnected && drawTerritory(map, { ...getTerritory(), color });
  let resizeTimer;
  const resize = () => {
    clearTimeout(resizeTimer);
    resizeTimer = setTimeout(drawMap, 150);
  };
  globalThis.addEventListener("resize", resize);
  const close = () => {
    if (activeDossier?.dialog !== dialog) return;
    activeDossier = null;
    unsubscribe();
    off(STATE_BUS_EVENTS.RENDER_COUNTRY_LIST, refreshContext);
    globalThis.removeEventListener("resize", resize);
    clearTimeout(resizeTimer);
    document.removeEventListener("keydown", handleKeydown, true);
    signal?.removeEventListener("abort", close);
    host?.removeEventListener("close", close);
    if (host && overlay.open) overlay.close();
    overlay.remove();
    // 弹层打开期间检查器可能重绘过身份卡。
    if (!host || (host.open && host.isConnected && !signal?.aborted)) {
      restoreFocusOrigin(previouslyFocused, host ? null : document.querySelector(".country-dossier-card"));
    }
  };
  function handleKeydown(event) {
    if (event.defaultPrevented || (getActiveModal() !== modal && !(host && overlay.open && overlay.contains(event.target)))) return;
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      close();
      return;
    }
    // 全局快捷键在弹层打开时整体让出；档案能调档，撤销与重做在这里接上。
    const chord = editor && !readOnly && event.target?.tagName !== "INPUT" ? keyboardChord(event) : "";
    if (chord === "Mod+Z" || chord === "Mod+Shift+Z" || chord === "Mod+Y") {
      event.preventDefault();
      if (chord === "Mod+Z") editor.undo();
      else editor.redo();
      return;
    }
    trapSurfaceTab(event, modal);
  }
  activeDossier = { dialog, close };
  refreshEstimate();
  document.addEventListener("keydown", handleKeydown, true);
  closeButton.addEventListener("click", close);
  signal?.addEventListener("abort", close, { once: true });
  if (host) {
    host.addEventListener("close", close, { once: true });
    overlay.addEventListener("cancel", (event) => {
      event.preventDefault();
      event.stopPropagation();
      close();
    });
    overlay.addEventListener("close", close);
    overlay.showModal();
  }
  overlay.addEventListener("click", (event) => {
    if (event.target === overlay) close();
  });
  globalThis.requestAnimationFrame(() => {
    if (host ? overlay.open : getActiveModal() === modal) focusSurface(modal);
    // 先让档案出现，再画版图；画布尺寸来自样式表。
    styled.then(() => {
      if (view && reading?.scroll && dialog.isConnected) view.body.scrollTop = reading.scroll;
      setTimeout(drawMap, 30);
    });
  });
  return { close };
}
