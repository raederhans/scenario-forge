import { getEffectiveLeader, getEffectiveSpiritIds } from "../core/country_profiles.js";
import { setCountryLeader, setCountrySpirits } from "../core/country_profile_override_commands.js";

// Both pickers preview the selection before committing a single project edit.
export function createDossierLibrary({ el, image, text, panel, profile, doc, library, code, zh, readOnly,
  getOverrides, navigate }) {
  const label = (cn, en) => zh ? cn : en;
  const action = (caption, handler, style = "") => {
    const node = el("button", `cd-action ${style}`, caption);
    node.type = "button";
    node.addEventListener("click", handler);
    return node;
  };
  const search = (placeholder, onInput) => {
    const node = el("input", "input cd-search");
    node.type = "search";
    node.placeholder = placeholder;
    node.setAttribute("aria-label", placeholder);
    node.addEventListener("input", onInput);
    return node;
  };
  const matches = (query, values) => !query || values.some(value =>
    [value?.zh, value?.en, typeof value === "string" && value].some(s => s && s.toLowerCase().includes(query)));
  const thumbnail = (id, fallback) => {
    if (!id) return el("span", "cd-no-portrait", fallback);
    const node = image(id);
    node.loading = "lazy";
    return node;
  };
  const opening = label("开局", "Opening");
  const current = label("现任", "Current");
  const leaderNow = () => getEffectiveLeader(profile, getOverrides(), code, library);
  const canAppoint = !readOnly && library?.leadersAvailable;
  const candidates = Array.isArray(library?.countries?.[code]) ? library.countries[code] : [];
  const openingPerson = { ...profile.leader, id: "", bio: library?.openingBios?.[code] || profile.leader.bio,
    history: library?.stories?.[code]?.openingHistory };
  let people = [];
  const position = person => text(person.title) || text(person.ideology)
    || text(doc.subtypes?.[person.subtype]?.name) || label("国家领导人", "National leader");
  const leaderCard = panel("", "cd-leader");
  const roster = panel(label("领导人", "Leadership"), "cd-roster");
  const preview = el("div", "cd-person-preview");
  const grid = el("div", "cd-candidates");
  const picker = el("div", "cd-picker");
  const peopleSearch = search(label("搜索姓名、政治倾向或经历", "Search names, ideologies or biographies"), renderPeople);
  const noCandidates = el("small", "", library?.leadersAvailable === false
    ? label("人物资料暂时无法加载，请重新打开档案重试。", "Reopen the dossier to retry loading the roster.")
    : label("暂未收录其他候选人。", "No other candidates recorded."));
  const lineup = el("div", "cd-lineup");
  lineup.append(preview, picker);
  const reader = el("article", "cd-biography");
  reader.hidden = true;
  roster.append(lineup, reader);
  let selectedLeader = leaderNow().id || "";

  function showLeader() {
    reader.hidden = true;
    lineup.hidden = false;
    const person = people.find(row => row.id === selectedLeader) || openingPerson;
    const active = (leaderNow().id || "") === person.id;
    const info = el("div", "cd-person-info");
    const branch = doc.scenario_id === "modern_world" && person.id && label("剧情分支", "Alternative storyline");
    info.append(el("small", "", [!person.id && opening, active ? current : person.id && label("候选人", "Candidate"),
      branch].filter(Boolean).join(" · ")), el("strong", "", text(person.name)), el("span", "", position(person)));
    if (person.title && person.ideology) info.appendChild(el("small", "", text(person.ideology)));
    const prose = text(person.bio);
    const history = text(person.history);
    if (prose) {
      const bio = el("p", "", prose);
      bio.tabIndex = 0;
      info.appendChild(bio);
      if (history || prose.length > (zh ? 120 : 360)) {
        const read = action(label("阅读人物故事", "Read biography"), () => {
          const back = action(label("‹ 返回人物列表", "‹ Back to people"), () => {
            reader.hidden = true;
            lineup.hidden = false;
            read.focus();
          }, "cd-back-to-people");
          const title = el("div", "cd-bio-title");
          const heading = el("div", "cd-bio-heading");
          heading.append(el("strong", "", text(person.name)), el("small", "",
            person.id ? label("候选人物 · 剧情分支", "Candidate · Alternative storyline")
              : label("开局领导人", "Opening leader")));
          title.append(thumbnail(person.portrait, text(person.name).slice(0, 1)), heading, back);
          reader.replaceChildren(title, el("div", "cd-prose", history || prose));
          lineup.hidden = true;
          reader.hidden = false;
          back.focus();
        }, "cd-read-bio");
        info.appendChild(read);
      }
    }
    if (canAppoint && !active) {
      info.append(el("small", "", label("任命只更换领导人，政体和执政党保持不变。",
        "Appointment keeps the current government and ruling party.")),
      action(person.id ? label("确认任命", "Confirm appointment") : label("恢复开局领导人", "Restore opening leader"),
        () => setCountryLeader(code, person.id), "is-primary"));
    }
    preview.replaceChildren(thumbnail(person.portrait, text(person.name).slice(0, 1)), info);
    for (const node of grid.children) node.setAttribute("aria-pressed", String(node.dataset.person === person.id));
  }

  function renderPeople() {
    const query = (peopleSearch.value || "").trim().toLowerCase();
    const active = leaderNow().id || "";
    // A biography may mention another candidate. Keep that person's own entry first.
    const rows = [], roles = [], mentions = [];
    for (const person of people) {
      if (matches(query, [person.name, person.id])) rows.push(person);
      else if (matches(query, [person.ideology, person.title])) roles.push(person);
      else if (matches(query, [person.bio, person.history])) mentions.push(person);
    }
    rows.push(...roles, ...mentions);
    grid.replaceChildren(...rows.map(person => {
      const btn = action("", () => {
        selectedLeader = person.id;
        showLeader();
        if (globalThis.matchMedia("(max-width: 820px)").matches) preview.scrollIntoView?.({ block: "nearest" });
      }, "cd-candidate");
      btn.dataset.person = person.id;
      btn.append(thumbnail(person.portrait, text(person.name).slice(0, 1)), el("b", "", text(person.name)),
        el("small", "", person.id === active ? current : !person.id ? opening : position(person)));
      return btn;
    }));
    if (!rows.length) grid.appendChild(el("small", "cd-empty", label("没有匹配的人物", "No matching people")));
    showLeader();
  }

  function refreshLeader() {
    const person = leaderNow();
    selectedLeader = person.id || "";
    // Only offer a retired entry while it is the current appointment in a saved project.
    const legacy = library?.legacyLeaders?.[code]?.find?.(item => item.id === selectedLeader);
    people = legacy ? [openingPerson, legacy, ...candidates] : [openingPerson, ...candidates];
    if (people.length > 1) picker.replaceChildren(peopleSearch, grid);
    else picker.replaceChildren(noCandidates);
    const open = () => {
      selectedLeader = leaderNow().id || "";
      peopleSearch.value = "";
      renderPeople();
      navigate("people");
    };
    const portrait = action("", open, "cd-portrait");
    portrait.setAttribute("aria-label", label("查看人物", "View leader"));
    portrait.appendChild(thumbnail(person.portrait, text(person.name).slice(0, 1)));
    leaderCard.replaceChildren(portrait, el("b", "", text(person.name)), el("small", "", position(person)),
      action(canAppoint && candidates.length ? label("更换领导人", "Change leader") : label("查看人物", "View leader"),
        open, "cd-change-leader"));
    if (canAppoint && selectedLeader) leaderCard.appendChild(action(label("恢复开局", "Restore opening"),
      () => setCountryLeader(code, ""), "cd-restore-leader"));
    renderPeople();
  }

  const spirits = { ...doc.spirits, ...library?.spirits };
  const canEdit = !readOnly && library?.spiritsAvailable;
  const activeIds = () => getEffectiveSpiritIds(profile, getOverrides(), code, library);
  const summary = panel("National Spirits", "cd-spirit-summary");
  const chips = el("div", "cd-spirits");
  summary.firstChild.appendChild(action(canEdit ? label("管理精神", "Manage spirits") : label("查看详情", "Details"),
    () => navigate("spirits")));
  summary.appendChild(chips);
  const spiritPage = el("div", "cd-spirit-page");
  const owned = panel("National Spirits", "cd-owned");
  const cards = el("div", "cd-owned-list");
  const reset = action(label("恢复开局精神", "Restore opening spirits"), () => setCountrySpirits(code, null));
  if (canEdit) owned.firstChild.appendChild(reset);
  owned.appendChild(cards);
  spiritPage.appendChild(owned);
  if (library?.spiritsAvailable === false) owned.appendChild(el("small", "",
    label("精神库暂时无法加载，请重新打开档案重试。", "Reopen the dossier to retry loading the library.")));

  const groups = new Map();
  for (const [id, row] of Object.entries(spirits)) {
    if (!row.group) continue;
    if (!groups.has(row.group)) groups.set(row.group, []);
    groups.get(row.group).push(id);
  }
  for (const ids of groups.values()) ids.sort((a, b) => spirits[a].stage - spirits[b].stage);
  const catalogue = panel(label("精神库", "Spirit library"), "cd-catalogue");
  if (canEdit) owned.firstChild.appendChild(action(label("添加精神", "Add spirit"), () => {
    replaceId = "";
    searchBox.value = "";
    renderResults();
    searchBox.focus();
  }, "is-primary"));
  const results = el("div", "cd-results");
  const searchBox = search(label("搜索名称或说明", "Search names or descriptions"), () => renderResults());
  const filters = el("div", "cd-filters");
  const replacing = el("div", "cd-replacing");
  const total = el("small");
  total.setAttribute("aria-live", "polite");
  let filter = "generic";
  let replaceId = "";
  const tabs = [
    ["generic", label("通用", "General")], ["opening", label("本国开局", "Opening")], ["all", label("全部", "All")],
  ];
  for (const [key, name] of tabs) {
    const node = action(name, () => { filter = key; renderResults(); });
    node.dataset.filter = key;
    filters.appendChild(node);
  }
  filters.appendChild(total);
  catalogue.append(replacing, searchBox, filters, results);
  if (canEdit) spiritPage.appendChild(catalogue);
  const names = id => text(spirits[id]?.name) || id;
  const emblem = id => thumbnail(spirits[id]?.image, "✦");
  function apply(id, previous) {
    const ids = activeIds();
    const group = spirits[id].group;
    const index = previous ? ids.indexOf(previous) : ids.findIndex(item => group && spirits[item]?.group === group);
    if (index < 0) ids.push(id);
    else ids[index] = id;
    if (setCountrySpirits(code, ids)) replaceId = "";
  }
  function renderResults(limit = 24) {
    if (!canEdit) return;
    const ids = activeIds();
    if (!ids.includes(replaceId)) replaceId = "";
    replacing.hidden = !replaceId;
    if (replaceId) replacing.replaceChildren(el("b", "", label("正在替换 · ", "Replacing · ") + names(replaceId)),
      action(label("取消", "Cancel"), () => { replaceId = ""; renderResults(); }));
    for (const item of filters.children) {
      if (item.dataset.filter) item.setAttribute("aria-pressed", String(filter === item.dataset.filter));
    }
    const query = (searchBox.value || "").trim().toLowerCase();
    const matchesFilter = Object.keys(spirits).filter(id => {
      const row = spirits[id];
      if (filter === "generic" && !row.generic || filter === "opening" && !profile.spirits?.includes(id)) return false;
      return matches(query, [row.name, row.description, id]);
    });
    total.textContent = String(matchesFilter.length);
    results.replaceChildren();
    if (limit === 24) results.scrollTop = 0;
    for (const id of matchesFilter.slice(0, limit)) {
      const row = spirits[id];
      const conflict = row.group && ids.find(item => spirits[item]?.group === row.group);
      const previous = replaceId || conflict;
      const blocked = conflict && previous !== conflict;
      const added = ids.includes(id);
      const item = el("div", "cd-result");
      const info = el("div");
      info.append(el("b", "", names(id)), el("small", "", text(row.description)));
      const btn = action(added ? label("已拥有", "Active") : blocked ? label("同组冲突", "Conflict")
        : previous ? label("替换", "Replace") : label("添加", "Add"), () => apply(id, previous));
      btn.disabled = !!(added || blocked);
      if (conflict && !added) info.appendChild(el("small", "cd-conflict",
        (blocked ? label("已拥有同组精神 · ", "Already active · ") : label("将替换 · ", "Replaces · ")) + names(conflict)));
      btn.setAttribute("aria-label", btn.textContent + " · " + names(id));
      item.append(emblem(id), info, btn);
      results.appendChild(item);
    }
    if (!matchesFilter.length) results.appendChild(el("small", "cd-empty", label("没有匹配的精神", "No matching spirits")));
    if (matchesFilter.length > limit) results.appendChild(action(label("显示更多", "Show more"), () => renderResults(limit + 24)));
  }

  function refreshSpirits() {
    const ids = activeIds();
    reset.hidden = !getOverrides()?.[code]?.spirits;
    chips.replaceChildren();
    cards.replaceChildren();
    for (const id of ids) {
      const row = spirits[id];
      if (!row) continue;
      const card = el("article", "cd-spirit-detail");
      card.tabIndex = -1;
      const chip = action("", () => {
        navigate("spirits");
        card.focus({ preventScroll: true });
        card.scrollIntoView?.({ block: "nearest" });
      }, "cd-spirit-chip");
      chip.title = text(row.description) || names(id);
      chip.append(emblem(id), el("span", "", names(id)));
      chips.appendChild(chip);
      const head = el("div", "cd-spirit-title");
      head.append(emblem(id), el("b", "", names(id)));
      if (canEdit) head.append(action(label("替换", "Replace"), () => {
        replaceId = id;
        searchBox.value = "";
        filter = "all";
        renderResults();
        searchBox.focus();
      }), action(label("移除", "Remove"), () => setCountrySpirits(code, ids.filter(item => item !== id))));
      card.appendChild(head);
      if (text(row.description)) card.appendChild(el("p", "", text(row.description)));
      const stages = groups.get(row.group);
      if (canEdit && stages?.length > 1) {
        const select = el("select", "input cd-stage");
        select.setAttribute("aria-label", label("切换阶段 · ", "Change stage · ") + names(id));
        for (const key of stages) {
          const option = el("option", "", names(key));
          option.value = key;
          select.appendChild(option);
        }
        select.value = id;
        select.addEventListener("change", () => apply(select.value, id));
        card.appendChild(select);
      }
      cards.appendChild(card);
    }
    if (!ids.length) {
      for (const parent of [chips, cards]) parent.appendChild(el("small", "cd-empty", label("暂无国家精神", "No active spirits")));
    }
    renderResults();
  }
  refreshLeader();
  refreshSpirits();
  let lastLeader = leaderNow();
  let lastIds = activeIds().join("|");
  function refresh() {
    const nextLeader = leaderNow();
    const nextIds = activeIds().join("|");
    if (lastLeader.id !== nextLeader.id) {
      lastLeader = nextLeader;
      refreshLeader();
    }
    if (lastIds !== nextIds || !reset.hidden !== !!getOverrides()?.[code]?.spirits) {
      lastIds = nextIds;
      refreshSpirits();
    }
  }
  return { leaderCard, roster, summary, spiritPage, refresh };
}
