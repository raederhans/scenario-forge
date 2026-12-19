export function focusLandFeatures(features, focusGeoBounds) {
  const collection = { type: "FeatureCollection", features };
  const bounds = globalThis.d3.geoBounds(collection).flat();
  if (bounds.every(Number.isFinite)) {
    focusGeoBounds(bounds, { animate: true, maxScale: 8, geometry: collection });
  }
}

export function createRegionSearchController({
  documentRef, state, t, getFeatureOwnerCode, getFeatureLabel, getOwnerLabel = code => code,
  getRegionLabel = feature => feature?.properties?.admin1_group || "",
  selectLandFeatureById, focusGeoBounds, addRegionToSelection = null, maxResults = 30,
}) {
  const tr = (key) => t(key, "ui");
  let country = "";
  let block, input, results, status, actionGroup, locateAction, addAction;
  // 与国家搜索共用输入框时，国家列表靠 input 事件过滤：清空后要补发一次，选中地块也不改写查询词。
  let sharedInput = false;
  let matches = [];
  let activeIndex = -1;
  let actionMode = "locate";
  let searchContext = null;
  const normalizeCode = (code) => String(code || "").trim().toUpperCase();

  function announce(text, visible = false) {
    status.textContent = text;
    status.classList.toggle("visually-hidden", !visible);
  }

  function setActionMode(mode) {
    actionMode = mode;
    locateAction?.setAttribute("aria-pressed", String(mode === "locate"));
    addAction?.setAttribute("aria-pressed", String(mode === "add"));
  }

  function setActive(index) {
    activeIndex = index;
    Array.from(results.children).forEach((option, i) => {
      if (i < matches.length) option.setAttribute("aria-selected", String(i === index));
    });
    if (index < 0) input.removeAttribute("aria-activedescendant");
    else input.setAttribute("aria-activedescendant", `regionSearchOption-${index}`);
  }

  function showMatches() {
    results.classList.remove("hidden");
    input.setAttribute("aria-expanded", "true");
    if (actionGroup) actionGroup.hidden = false;
  }

  function close({ resetAction = true } = {}) {
    results.classList.add("hidden");
    input.setAttribute("aria-expanded", "false");
    setActive(-1);
    if (actionGroup) actionGroup.hidden = true;
    if (resetAction) {
      setActionMode("locate");
      status.classList.add("visually-hidden");
    }
  }

  function clear() {
    const hadValue = !!input.value;
    input.value = "";
    matches = [];
    searchContext = null;
    results.replaceChildren();
    announce("");
    close();
    if (sharedInput && hadValue) input.dispatchEvent(new Event("input"));
  }

  function select(index) {
    const { id, label } = matches[index];
    if (selectLandFeatureById(id)) {
      const feature = state.landIndex.get(id);
      if (feature?.geometry) focusLandFeatures([feature], focusGeoBounds);
      announce(tr("Selected {name}").replace("{name}", `${label} (${id})`));
      if (!sharedInput) input.value = label;
      close();
    } else {
      announce(tr("Region is not loaded yet."));
    }
    input.focus();
  }

  function activate(index) {
    if (actionMode !== "add") return select(index);
    const { id, label } = matches[index];
    const feature = state.landIndex?.get(id);
    const isCurrent = searchContext?.scenario === state.activeScenarioId
      && searchContext?.scene === state.sceneGeneration
      && searchContext?.project === state.projectFileBinding;
    const ownerMatches = !country || (feature && normalizeCode(getFeatureOwnerCode(id, feature)) === country);
    const added = !!feature && isCurrent && ownerMatches && addRegionToSelection(id);
    if (!isCurrent || !feature || !ownerMatches) {
      if (!isCurrent) setActionMode("locate");
      search();
    }
    else if (matches[index]?.id === id) setActive(index);
    announce(added
      ? tr("Region added to selection: {name}").replace("{name}", label)
      : tr("Region unavailable or not editable."), true);
    input.focus();
  }

  function search() {
    const query = input.value.trim().toLowerCase();
    matches = [];
    results.replaceChildren();
    close({ resetAction: !query });
    announce("");
    if (!query) return;
    searchContext = { scenario: state.activeScenarioId, scene: state.sceneGeneration, project: state.projectFileBinding };
    for (const [id, feature] of state.landIndex) {
      const owner = getFeatureOwnerCode(id, feature) || "";
      if (country && normalizeCode(owner) !== country) continue;
      const label = getFeatureLabel(feature, id);
      // The source name stays searchable when the UI shows a translated label.
      const sourceName = String(feature?.properties?.name || "").trim();
      const keys = [label, sourceName, id].map((value) => value.toLowerCase());
      if (keys.some((value) => value.includes(query))) {
        matches.push({
          id,
          label,
          owner,
          sourceName: sourceName && sourceName !== label ? sourceName : "",
          prefix: keys.some((value) => value.startsWith(query)),
        });
      }
    }
    matches.sort((a, b) => Number(b.prefix) - Number(a.prefix) || a.label.localeCompare(b.label));
    const count = matches.length;
    matches = matches.slice(0, maxResults);
    matches.forEach(({ id, label, sourceName, owner }, index) => {
      const option = documentRef.createElement("li");
      option.id = `regionSearchOption-${index}`;
      option.setAttribute("role", "option");
      option.setAttribute("aria-selected", "false");
      option.setAttribute("data-feature-id", id);
      const name = documentRef.createElement("span");
      name.textContent = label;
      const detail = documentRef.createElement("span");
      detail.className = "region-search-id";
      const context = [!country && owner && getOwnerLabel(owner), getRegionLabel(state.landIndex.get(id), id)];
      detail.textContent = [...new Set([...context, id, sourceName].filter(value => value && value !== label))].join(" · ");
      option.append(name, detail);
      option.addEventListener("click", () => activate(index));
      results.appendChild(option);
    });
    if (count > maxResults) {
      const note = documentRef.createElement("li");
      note.setAttribute("role", "option");
      note.setAttribute("aria-disabled", "true");
      note.className = "region-search-limit";
      note.textContent = tr("Showing first {count} matches. Refine the search.").replace("{count}", maxResults);
      results.appendChild(note);
    }
    announce(count === 1
      ? tr("1 matching region")
      : count
        ? tr("{count} matching regions").replace("{count}", count)
        : tr("No matching regions"));
    if (matches.length) {
      showMatches();
    }
  }

  function onKeyDown(event) {
    // Enter/arrows/Escape belong to the IME while a composition is active.
    if (event.isComposing || event.keyCode === 229) return;
    const open = input.getAttribute("aria-expanded") === "true";
    if (event.key === "Escape") {
      if (!open && !input.value) return;
      event.preventDefault();
      event.stopPropagation();
      if (open) close();
      else clear();
    } else if ((event.key === "ArrowDown" || event.key === "ArrowUp") && matches.length) {
      event.preventDefault();
      showMatches();
      const next = activeIndex < 0
        ? (event.key === "ArrowDown" ? 0 : matches.length - 1)
        : (activeIndex + (event.key === "ArrowDown" ? 1 : -1) + matches.length) % matches.length;
      setActive(next);
      results.children[next].scrollIntoView({ block: "nearest" });
    } else if (event.key === "Enter" && open && (activeIndex >= 0 || matches.length === 1)) {
      event.preventDefault();
      activate(activeIndex >= 0 ? activeIndex : 0);
    }
  }

  function createActionGroup() {
    if (typeof addRegionToSelection !== "function") return null;
    const group = documentRef.createElement("div");
    group.className = "region-search-actions";
    group.setAttribute("role", "group");
    group.setAttribute("aria-label", tr("Region search action"));
    group.setAttribute("data-i18n-aria-label", "Region search action");
    group.hidden = true;

    function modeButton(id, mode, label) {
      const button = documentRef.createElement("button");
      button.id = id;
      button.type = "button";
      button.className = "btn-secondary region-search-mode";
      button.setAttribute("data-i18n", label);
      button.setAttribute("aria-pressed", String(actionMode === mode));
      button.textContent = tr(label);
      button.addEventListener("click", () => {
        setActionMode(mode);
        announce(tr(label));
        input.focus();
      });
      return button;
    }

    locateAction = modeButton("regionSearchLocateMode", "locate", "Locate");
    addAction = modeButton("regionSearchAddMode", "add", "Add region to selection");
    group.append(locateAction, addAction);
    return group;
  }

  function mount(container, { input: existingInput = null } = {}) {
    sharedInput = !!existingInput;
    let label = null;
    let row = null;
    if (sharedInput) {
      input = existingInput;
      for (const [key, value] of Object.entries({
        role: "combobox", "aria-autocomplete": "list",
        "aria-expanded": "false", "aria-controls": "regionSearchResults",
      })) input.setAttribute(key, value);
      block = documentRef.createElement("div");
      block.className = "region-search-block";
    } else {
      block = documentRef.createElement("div");
      block.className = "card-flat inspector-search-block region-search-block";
    label = documentRef.createElement("label");
    label.className = "visually-hidden";
    label.setAttribute("for", "regionSearchInput");
    label.setAttribute("data-i18n", "Find region");
    label.textContent = tr("Find region");
    row = documentRef.createElement("div");
    row.className = "inspector-search-input-row";
    row.innerHTML = '<svg class="inspector-search-icon" viewBox="0 0 24 24" fill="none" aria-hidden="true"><circle cx="11" cy="11" r="6.5" stroke="currentColor" stroke-width="1.6"></circle><path d="M16 16 20 20" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"></path></svg>';
    input = documentRef.createElement("input");
    input.id = "regionSearchInput";
    input.className = "input inspector-search-input";
    for (const [key, value] of Object.entries({
      type: "search", role: "combobox", "aria-autocomplete": "list",
      "aria-expanded": "false", "aria-controls": "regionSearchResults",
      placeholder: tr("Search region name or ID…"),
      "data-i18n-placeholder": "Search region name or ID…", autocomplete: "off", spellcheck: "false",
    })) input.setAttribute(key, value);
    row.appendChild(input);
    }
    results = documentRef.createElement("ul");
    results.id = "regionSearchResults";
    results.className = "region-search-results hidden";
    results.setAttribute("role", "listbox");
    results.setAttribute("aria-label", tr("Matching regions"));
    results.setAttribute("data-i18n-aria-label", "Matching regions");
    status = documentRef.createElement("p");
    status.id = "regionSearchStatus";
    status.className = "region-search-status visually-hidden";
    status.setAttribute("aria-live", "polite");
    actionGroup = createActionGroup();
    if (!sharedInput) block.append(label, row);
    if (actionGroup) block.appendChild(actionGroup);
    block.append(results, status);
    container.appendChild(block);
    input.addEventListener("input", search);
    input.addEventListener("keydown", onKeyDown);
  }

  function setCountry(code) {
    const next = normalizeCode(code);
    if (next === country) return;
    country = next;
    clear();
  }

  function destroy() {
    input.removeEventListener("input", search);
    input.removeEventListener("keydown", onKeyDown);
    block.remove();
  }

  return { mount, setCountry, destroy };
}
