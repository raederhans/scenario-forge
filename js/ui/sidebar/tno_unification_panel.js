import { loadUnification } from "../../core/scenario/tno_layers.js";
import { applyUnification, unificationCapitals } from "../../core/scenario/tno_unification.js";
import { setDataImageSource } from "../../core/country_profiles.js";

function element(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text) node.textContent = text;
  return node;
}

function field(parent, title, key) {
  const label = element("label", "tno-field", title);
  const select = element("select", "select-input");
  select.dataset.unification = key;
  label.append(select);
  parent.append(label);
  return select;
}

function option(parent, value, text) {
  const node = element("option", "", text);
  node.value = value;
  parent.append(node);
}

function check(parent, title) {
  const label = element("label", "toggle-label");
  const input = element("input", "checkbox-input");
  input.type = "checkbox";
  input.checked = true;
  label.append(input, element("span", "", title));
  parent.append(label);
  return input;
}

function action(parent, title, id) {
  const node = element("button", "sidebar-action-secondary", title);
  node.type = "button";
  node.dataset.unification = id;
  parent.append(node);
  return node;
}

export function createUnificationPanel({ state, appendActionSection, focusFeatureIds, showToast, resize }) {
  let last;
  return function render(container, country) {
    const tag = country.code;
    const entry = state.scenarioCountriesByTag?.[tag];
    if (state.activeScenarioId !== "tno_1962" || entry?.inspector_group_id !== "scenario_group_russia_region"
      || !entry.feature_count) return;
    const zh = state.currentLanguage === "zh";
    const tr = (a, b) => zh ? a : b;
    const name = item => (zh ? item?.zh : item?.en) || item?.en || "";
    const body = appendActionSection(container, tr("俄罗斯统一推演", "Russian reunification"), {
      collapsible: true, defaultOpen: true, rememberKey: "territories-presets:russia",
    });
    const form = element("div", "tno-unification");
    body.append(form);
    const snapshot = state.activeScenarioManifest;
    async function populate() {
      form.textContent = tr("正在载入统一方案…", "Loading scenarios…");
      let catalog;
      try {
        catalog = await loadUnification();
      } catch {
        form.replaceChildren();
        action(form, tr("载入失败，点击重试", "Load failed. Retry"), "retry").onclick = populate;
        return;
      }
      if (!form.isConnected || state.activeScenarioManifest !== snapshot) return;
      const { territories, identities } = catalog;
      const home = territories.homeByTag[tag];
      if (!home) { body.closest("details").hidden = true; return; }
      const routes = identities.byTag[tag] || [];
      const saved = last?.tag === tag && last.manifest === snapshot ? last : null;
      form.replaceChildren();
      const area = field(form, tr("领土范围", "Territory"), "region");
      option(area, "", tr("保留当前版图", "Keep current territory"));
      const west = ["west_russia", "west_siberia", "southern_urals"].includes(home);
      const union = west ? "western_union" : "eastern_union";
      const main = [home, union, "russia"];
      const groups = [
        [tr("统一进程", "Unification"), main.map(id => territories.regions.find(r => r.id === id)).filter(Boolean)],
        [tr("其他地区", "Other regions"), territories.regions.filter(r => !main.includes(r.id) && r.kind !== "claim")],
        [tr("领土诉求与历史推演", "Claims and alternate borders"), territories.regions.filter(r => r.kind === "claim")],
      ];
      for (const [label, regions] of groups) {
        const group = element("optgroup");
        group.label = label;
        for (const r of regions) option(group, r.id, name(r.name));
        area.append(group);
      }
      area.value = saved?.regionId ?? home;
      const note = element("div", "tno-note");
      form.append(note);
      const route = field(form, tr("国家路线", "National identity"), "route");
      route.closest(".tno-field").hidden = !routes.length;
      const preview = element("div", "tno-route-preview");
      const image = element("img");
      image.alt = "";
      const title = element("span");
      preview.append(image, title);
      const switches = element("div", "tno-route-options");
      const rename = check(switches, tr("国名", "Name"));
      const flag = check(switches, tr("旗帜", "Flag"));
      form.append(preview, switches);
      const capital = field(form, tr("首都", "Capital"), "capital");
      const actions = element("div", "tno-route-options");
      form.append(actions);
      const locate = action(actions, tr("定位", "Locate"), "locate");
      const apply = action(actions, tr("应用方案", "Apply"), "apply");
      const reset = action(form, tr("还原开局国名、旗帜和首都", "Reset name, flag and capital"), "reset");
      reset.hidden = !state.countryProfileOverrides?.[tag]?.unificationFlag && !state.countryNameOverrides?.[tag]
        && !state.capitalOverrides?.[tag];
      const getArea = () => territories.regions.find(r => r.id === area.value);
      const getRoute = () => routes.find(r => r.id === route.value);
      const selection = () => ({ tag, regionId: area.value, routeId: route.value, cityId: capital.value,
        rename: rename.checked, flag: flag.checked });
      function remember() {
        last = { ...selection(), manifest: snapshot };
        apply.disabled = !area.value && !(route.value && (rename.checked || flag.checked || capital.value));
      }
      function displayRoute(preferredCity = "") {
        const item = getRoute();
        preview.hidden = switches.hidden = capital.closest(".tno-field").hidden = !item;
        capital.replaceChildren();
        option(capital, "", tr("保留当前首都", "Keep current capital"));
        if (item) {
          title.textContent = name(item.name);
          setDataImageSource(image, item.flag);
          for (const city of unificationCapitals(state, tag, item, getArea())) option(capital, city.cityId, name(city.name));
          if (preferredCity && [...capital.options].some(o => o.value === preferredCity)) capital.value = preferredCity;
        }
        remember();
        resize();
      }
      function displayArea(preferredRoute = "", preferredCity = "") {
        const region = getArea();
        locate.disabled = !region;
        note.textContent = region ? [tr(region.ids.length + " 个地块", region.ids.length + " areas"), name(region.description)].filter(Boolean).join(" · ") : "";
        note.hidden = !region;
        route.replaceChildren();
        option(route, "", tr("保留国家身份", "Keep current identity"));
        const stage = region?.id === "russia" ? "national" : region?.kind === "union" ? "superregional" : "regional";
        const stages = { regional: tr("地区", "Regional"), superregional: tr("跨区", "Superregional"), national: tr("全俄", "National") };
        for (const key of [stage, ...Object.keys(stages).filter(k => k !== stage)]) {
          const matches = routes.filter(r => r.stage === key);
          if (!matches.length) continue;
          const group = element("optgroup");
          group.label = stages[key];
          for (const r of matches) option(group, r.id, stages[key] + " · " + name(r.route));
          route.append(group);
        }
        if (preferredRoute) route.value = preferredRoute;
        displayRoute(preferredCity);
      }
      function commit(request) {
        const result = applyUnification(catalog, request);
        const errors = {
          color: tr("请为当前政权选择独立的国家颜色。", "Choose a distinct base color for this country."),
          coverage: tr("地块与开局数据不符，未应用。", "The selection does not match the opening borders."),
          capital: tr("首都已不在目标范围内，请重新选择。", "Choose a capital within the resulting territory."),
          busy: tr("请等待剧本载入完成。", "Wait for the scenario to finish loading."),
        };
        const message = result.error ? errors[result.error] || tr("方案不可用", "Selection unavailable")
          : !result.changed ? tr("当前地图已符合方案", "Already applied")
          : request.resetIdentity ? tr("已还原开局身份", "Opening identity restored")
          : tr("已应用统一方案，可撤销", "Scenario applied. Undo is available.");
        showToast(message, { tone: result.error ? "warning" : "info", duration: 2600 });
      }
      area.onchange = () => displayArea();
      route.onchange = () => displayRoute();
      rename.onchange = flag.onchange = capital.onchange = remember;
      locate.onclick = () => focusFeatureIds(getArea().ids);
      apply.onclick = () => commit(selection());
      reset.onclick = () => commit({ tag, resetIdentity: true });
      rename.checked = saved?.rename ?? true;
      flag.checked = saved?.flag ?? true;
      displayArea(saved?.routeId, saved?.cityId);
    }
    void populate();
  };
}
