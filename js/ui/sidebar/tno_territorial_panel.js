import { applyTerritorialQuestion, previewTerritorialQuestion } from "../../core/scenario/tno_territorial_questions.js";

export function renderTerritorialQuestions(body, cases, ctx, memory) {
  const { state, tag, tr, text, name, link, locate, resize, showToast, node, button, row } = ctx;
  const errors = {
    conflict: tr("存在第三方控制或自定义着色，已保留当前版图。", "Third-party or custom paint detected. Borders preserved."),
    coverage: tr("地块与剧本不匹配。", "Map data does not match this scenario."),
    color: tr("接收方需要独立的国家颜色。", "Choose a unique base color for the recipient."),
    busy: tr("请等待剧本加载完成。", "Wait for the scenario to load."),
  };
  const select = node("select", "select-input");
  select.dataset.tnoQuestion = "case";
  select.setAttribute("aria-label", tr("特殊领土", "Special territory"));
  for (const item of cases) select.add(new Option(text(item.title), item.id));
  if (cases.some(item => item.id === memory.get(tag))) select.value = memory.get(tag);
  body.append(cases.length > 1 ? select : node("strong", "tno-label", text(cases[0].title)));
  const panel = node("div", "tno-content");
  body.append(panel);
  function counts(entries) {
    const list = node("div", "tno-links");
    for (const [code, count] of Object.entries(entries)) {
      if (code.startsWith("color:")) list.append(node("span", "", code.slice(6) + " × " + count));
      else list.append(link(code, name(code) + " × " + count));
    }
    if (!list.childElementCount) list.textContent = tr("未收录", "Unrecorded");
    return list;
  }
  function render() {
    const item = cases.find(q => q.id === select.value) || cases[0];
    memory.set(tag, item.id);
    const preview = previewTerritorialQuestion(state, item);
    panel.replaceChildren(node("p", "tno-prose", text(item.description)));
    const related = node("div", "tno-links");
    for (const other of item.tags) if (other !== tag) related.append(link(other, name(other)));
    if (related.childElementCount) panel.append(row(tr("相关方", "Parties"), related));
    panel.append(
      row(tr("开局管理", "Opening"), counts(preview.openingOwners)),
      row(tr("当前控制", "Control"), counts(preview.owners)),
      row(tr("项目核心", "Cores"), counts(preview.cores)),
    );
    const focus = button(tr("定位范围", "Locate") + " · " + item.ids.length, () => locate(item.ids, text(item.title), item.bounds));
    focus.dataset.tnoQuestion = "locate";
    panel.append(focus);
    if (preview.error) panel.append(node("div", "tno-warning", errors[preview.error] || errors.coverage));
    else if (item.target) {
      const count = preview.changedIds.length;
      if (!count) {
        panel.append(node("p", "tno-prose", tr("已全部移交", "Transfer complete")));
      } else {
        panel.append(row(tr("移交预览", "Preview"), name(item.from) + " → " + name(item.target) + " × " + count));
        const apply = button(text(item.action), () => {
          const result = applyTerritorialQuestion(item);
          if (result.error) showToast(errors[result.error] || errors.coverage, { tone: "warning" });
          else if (result.changed) showToast(tr("已移交，可撤销。", "Transferred. Undo is available."), { tone: "info" });
          render();
        }, "sidebar-action-primary");
        apply.disabled = !!state.startupReadonly || !!state.scenarioApplyInFlight;
        apply.dataset.tnoQuestion = "apply";
        panel.append(apply);
      }
    }
    const source = node("details", "tno-source");
    source.append(node("summary", "", tr("领土资料依据", "Territorial sources")), node("div", "", item.source));
    panel.append(source);
    resize();
  }
  select.onchange = render;
  render();
}
