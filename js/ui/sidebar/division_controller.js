import { callRuntimeHook } from "../../core/state/index.js";
import { patchStrategicOverlayEditorState, setStrategicOverlayDirtyState } from "../../core/state/actions/strategic_overlay_actions.js";
import { requestRender } from "../../core/render_boundary.js";
import { startMapPointPick, cancelMapPointPick, getDivisionLandId, hoverDivision, divisionScreenPoint } from "../../core/map_renderer/public.js";
import { normalizeAnnotationView } from "../../core/state_defaults.js";
import { captureHistoryState, pushHistoryEntry } from "../../core/history_manager.js";
import { markDirty } from "../../core/dirty_state.js";
import {
  createDivision, changeDivisions, DIVISION_PRESETS, indexForces, isFront, mergeRoster,
  importedRosterProfile, BASE_ROSTER, EXPANDED_ROSTER, openingPositionChanges, applyStationChanges,
} from "../../core/divisions/model.js";
import { moveDivisions, moveHeadquarters, selectHeadquarters, selectDivision, commitForces, setDivisionEditor } from "../../core/divisions/actions.js";
import { divisionColor } from "../../core/divisions/markers.js";
import { stationKey } from "../../core/divisions/orders.js";
import { snapNearby, planDivisionMove } from "../../core/divisions/movement.js";
import { divisionDisplayName, hqDisplayName } from "../../core/divisions/names.js";
import { hasOpeningRoster, hasExpandedRoster, loadOpeningRoster } from "../../core/divisions/roster.js";
import { createDivisionView, element, syncChoices, HQ_LABELS } from "./division_view.js";
import { createRosterList, commandPath, filteredUnits, unitLocation } from "./division_roster.js";
import { compareOpening, renderReportDuties, renderStationList } from "./division_inspection.js";
import { bindDivisionFronts } from "./division_fronts.js";
import { bindDivisionCommands } from "./division_commands.js";
import { bindDivisionPlans } from "./division_plans.js";
import { createDivisionDock } from "./division_dock.js";
import { bindDivisionTransfer } from "./division_transfer.js";
import { createStationCard } from "./division_station_card.js";
import { showInspectorSymbol, updateSymbolKey } from "./division_symbols.js";

const cleared = { selectedIds: [], selectedHqId: "", stackIds: [] };
const defaultCountry = { hoi4_1936: "GER", hoi4_1939: "GER", tno_1962: "GER", rcw_1919: "SOV" };
const rosterOnlyNames = {
  SCF: "Sichuan forces (source roster)", GUL: "Gulf Governorate (source roster)", BRM: "British Burma",
  COG: "Belgian Congo", GDC: "Guangdong", NXM: "Ningxia Ma Clique", XIC: "Northeastern Army (source roster)", GSM: "Gansu Ma Clique",
};

export function createDivisionPanel({ state, mapRenderer, t, showToast, showAppDialog, getNationOptions }) {
  const left = document.getElementById("divisionRoster");
  const right = document.getElementById("divisionInspector");
  if (!left || !right) return { refresh() {}, navigate() {} };
  const ui = createDivisionView(left, right, t);
  const roster = createRosterList(ui, state, t);
  let editorSession, scenarioId, opening, cachedUnits, cachedHqs, index, displayedUnit;
  let inPanel = false, openingRequest, loadFailed = false, profile = BASE_ROSTER;
  let nationKey, nationOptions;
  let available = new Map(), openingCounts = new Map(), mode = "list", filtered = [];
  let openingById = new Map(), openingHqs = new Map(), rosterTag;
  let lastRevealed = "", lastLoadedTag = "", inspecting = [], locked = false, restoreRow = null;
  let pickToken;
  const editor = () => state.divisionEditor;
  const patch = values => patchStrategicOverlayEditorState(state, "divisionEditor", values);
  const text = (key, values) => t(key, "ui", values);
  const currentTag = () => editor().nationTag;
  const isNarrow = () => globalThis.matchMedia?.("(max-width: 1023px)").matches;
  const closeDrawers = () => { if (isNarrow()) callRuntimeHook(state, "toggleRightPanelFn", false); };
  const confirm = (title, message) => showAppDialog({
    title: text(title), message: text(message), confirmLabel: text(title), cancelLabel: text("Cancel"), tone: "warning",
  });

  function focus(points) {
    if (!points.length) return;
    const xs = points.map(point => point[0]), ys = points.map(point => point[1]);
    const bounds = [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)];
    const geometry = points.length === 1 ? { type: "Point", coordinates: points[0] } : { type: "MultiPoint", coordinates: points };
    mapRenderer.focusGeoBounds(bounds, { geometry, maxScale: Math.max(state.zoomTransform?.k || 1, 14) });
    closeDrawers();
  }
  const focusUnits = units => focus(units.filter(unit => unit.anchor).map(({ anchor }) => [anchor.lon, anchor.lat]));
  const selectMany = units => setDivisionEditor({ ...cleared, selectedIds: units.map(unit => unit.id) });
  const setMode = value => { mode = value; refresh(); };
  function selectHq(id, includeMembers = false) {
    if (!index.hqs.has(id)) return;
    const view = editor();
    if (view.selectedHqId !== id && (view.selectedHqId || view.selectedIds.length)) {
      inspecting.push({ selectedHqId: view.selectedHqId, inspectingHq: view.inspectingHq, selectedIds: [...view.selectedIds],
        stackIds: [...view.stackIds], frontId: view.frontId, mode, search: ui.search.value, status: ui.status.value,
        scroll: left.parentElement?.scrollTop, listScroll: ui.list.scrollTop });
      if (inspecting.length > 8) inspecting.shift();
    }
    selectHeadquarters(id, includeMembers);
  }
  const fronts = bindDivisionFronts({ state, ui, mapRenderer, t, showToast, confirm, closeDrawers, selectMany, focus });
  const commands = bindDivisionCommands({ state, ui, t, confirm, showToast, selectHq, setMode });
  const plans = bindDivisionPlans({ state, ui, mapRenderer, t, confirm, focus, closeDrawers, pickPosition, showToast });
  const dock = createDivisionDock({ state, ui, t, openBuilder() {
    ui.frontBuilder.open = true;
    callRuntimeHook(state, "toggleRightPanelFn", true);
    ui.frontBuilder.scrollIntoView({ block: "nearest" });
  } });
  const transfer = bindDivisionTransfer({ state, ui, t, locked: () => locked, refresh });
  const stationCard = createStationCard({ state, ui, t, isNarrow });

  function cancelPick() {
    if (state.mapPointPicker?.purpose === "division") cancelMapPointPick();
    pickToken = null;
    ui.pending.hidden = true;
  }
  function ensureVisible() {
    if (state.annotationView?.showDivisions === false) ui.visible.click();
  }
  function resetFilters() {
    inspecting = [];
    lastRevealed = "";
    ui.search.value = "";
    ui.editUnit.open = false;
    ui.newName.value = "";
    for (const [select, value] of [[ui.status, "all"], [ui.newParent, ""]]) {
      select.value = value;
      select._optionsKey = undefined;
    }
    commands.reset();
    roster.reset();
  }

  async function fetchOpening() {
    const session = editorSession;
    const requested = profile;
    if (!hasOpeningRoster(scenarioId) || openingRequest || opening) return;
    const request = {};
    openingRequest = request;
    loadFailed = false;
    try {
      const pack = await loadOpeningRoster(scenarioId, requested);
      if (request !== openingRequest || session !== editor() || pack.scenarioId !== state.activeScenarioId) return;
      opening = pack;
      openingById = new Map(pack.divisions.map(unit => [unit.id, unit]));
      openingHqs = new Map(pack.headquarters.map(hq => [hq.id, hq]));
      for (const row of pack.divisions) openingCounts.set(row.nationTag, (openingCounts.get(row.nationTag) || 0) + 1);
    } catch {
      if (request === openingRequest) loadFailed = true;
    } finally {
      if (request === openingRequest) {
        openingRequest = null;
        refresh();
      }
    }
  }

  function switchProfile(value) {
    profile = value;
    opening = null;
    openingById.clear();
    openingHqs.clear();
    openingCounts = new Map();
    openingRequest = null;
    loadFailed = false;
    if (hasOpeningRoster(scenarioId)) fetchOpening();
  }
  function importOpening(all) {
    if (!opening || opening.scenarioId !== state.activeScenarioId || editorSession !== editor()) return;
    const updates = mergeRoster(state, opening, all ? "" : currentTag());
    const count = (updates.divisions || state.divisions).length - state.divisions.length;
    if (!count) return;
    const tag = all && !openingCounts.has(currentTag()) ? opening.divisions[0].nationTag : currentTag();
    ensureVisible();
    cancelPick();
    resetFilters();
    if (commitForces("import-divisions", updates, { ...cleared, nationTag: tag, mapFilter: editor().mapFilter ? tag : "" })) {
      ui.placement.open = false;
      showToast(text("Loaded {count} divisions.", { count }));
      if (!all) focusUnits(state.divisions.filter(row => row.nationTag === tag));
    }
  }

  async function pickPosition(purpose, details) {
    if (locked) return;
    const placing = purpose === "place";
    const session = editor();
    const hqId = session.selectedHqId;
    const nationTag = currentTag();
    const ids = [...session.selectedIds];
    const revision = state.divisions;
    if (!nationTag || (purpose === "move" && !ids.length) || (purpose === "hq" && !hqId)) return;
    const token = { purpose, ids, hqId, nationTag, frontId: session.frontId, revision };
    pickToken = token;
    const entry = {
      nationTag, hqId: ui.newParent.value, presetId: ui.newType.value,
      label: ui.newName.value.trim() || text("Division {number}", {
        number: state.divisions.filter(row => row.nationTag === nationTag).length + 1,
      }),
    };
    ensureVisible();
    patch({ preview: null, selectionShape: "", editingFront: false, editingPlan: false });
    ui.lineEditor.open = false;
    if (state.operationalLineEditor.selectedId) mapRenderer.selectOperationalLineById("");
    const pointPromise = startMapPointPick({ purpose: "division" });
    ui.pending.hidden = false;
    ui.pickHint.textContent = text({
      place: "Click land to place the division. Esc cancels.",
      move: session.moveMode === "translate" && ids.length > 1 ? "Choose a new position for {name}. Others keep their spacing."
        : "Choose a station for {count} divisions. Esc cancels.",
      hq: "Choose a headquarters site. Subordinates stay in place.",
      rally: "Click land to mark a rally point.",
    }[purpose], { count: ids.length, name: divisionDisplayName(index.byId.get(ids[0]), session.nameStyle) });
    refresh();
    requestRender("division-pick");
    closeDrawers();
    const point = await pointPromise;
    if (pickToken !== token) return;
    cancelPick();
    refresh();
    requestRender("division-pick-end");
    if (!point || !inPanel || editor() !== session || revision !== state.divisions || currentTag() !== nationTag) return;
    if (!point.hostFeatureId) {
      showToast(text("Choose a land parcel for the division."));
      return;
    }
    const target = { lon: point.lon, lat: point.lat, featureId: point.hostFeatureId };
    if (purpose === "hq") {
      if (hqId === editor().selectedHqId) moveHeadquarters(hqId, target);
      return;
    }
    if (purpose === "rally") {
      plans.placeRally(details, target);
      return;
    }
    if (!placing) {
      const plan = planDivisionMove(state, ids, nationTag, target, {
        exact: session.exactPlacement, mode: ids.length > 1 ? session.moveMode : "gather",
        landAt: p => p[0] === target.lon && p[1] === target.lat ? target.featureId : getDivisionLandId(p),
      });
      if (plan.invalid) showToast(text("All units must have a land destination."));
      else moveDivisions(ids, nationTag, target, { plan });
      return;
    }
    const anchor = snapNearby(state, nationTag, target, [], session.exactPlacement);
    const changes = createDivision(state, { ...entry, anchor });
    const unit = changes.divisions?.at(-1);
    if (!unit) return;
    if (commitForces("create-division", changes)) {
      ui.newName.value = "";
      ui.placement.open = false;
      selectDivision(unit);
    }
  }

  function beginSession() {
    cancelPick();
    editorSession = editor();
    scenarioId = state.activeScenarioId;
    nationKey = null;
    mode = "list";
    lastLoadedTag = "";
    displayedUnit = null;
    resetFilters();
    fronts.reset();
    plans.reset();
    patch({ active: true });
    switchProfile(importedRosterProfile(state) || BASE_ROSTER);
    ui.placement.open = !hasOpeningRoster(scenarioId) && !state.divisions.length;
  }

  function refreshCountry() {
    const counts = new Map();
    for (const row of state.divisions) counts.set(row.nationTag, (counts.get(row.nationTag) || 0) + 1);
    const key = [state.currentLanguage, state.scenarioCountriesByTag, state.countryNames,
      state.topologyRevision, state.countryToFeatureIds?.size];
    if (!nationKey || key.some((value, i) => value !== nationKey[i])) {
      nationKey = key;
      nationOptions = getNationOptions().map(item => [item.value, item.label]);
    }
    available = new Map(nationOptions);
    for (const code of [...openingCounts.keys(), ...counts.keys(), ...state.headquarters.map(row => row.nationTag)]) {
      if (!available.has(code)) {
        const name = Object.hasOwn(rosterOnlyNames, code) ? text(rosterOnlyNames[code]) : "";
        available.set(code, name ? code + " · " + name : code);
      }
    }
    const choices = [...available].map(([code, label]) => {
      const value = counts.get(code) || openingCounts.get(code);
      return [code, value ? label + " · " + value : label];
    });
    const preferred = [currentTag(), state.divisions[0]?.nationTag, state.selectedInspectorCountryCode,
      defaultCountry[scenarioId], state.activeSovereignCode, choices[0]?.[0]].find(value => available.has(value));
    if (preferred !== currentTag()) patch({ ...cleared, nationTag: preferred || "" });
    syncChoices(ui.country, choices, currentTag());
    ui.color.style.backgroundColor = divisionColor(state, currentTag());
    if (!ui.legendContent.hidden) updateSymbolKey(ui.symbolKey, state, t);
    ui.filter.checked = !!editor().mapFilter;
    ui.visible.checked = state.annotationView?.showDivisions !== false;
  }

  function refreshOpening(busy) {
    ui.opening.hidden = !hasOpeningRoster(scenarioId);
    if (ui.opening.hidden) return;
    const imported = importedRosterProfile(state);
    const expanded = hasExpandedRoster(scenarioId);
    ui.profile.hidden = !expanded;
    ui.profile.disabled = !!imported || busy;
    syncChoices(ui.profile, [[BASE_ROSTER, text("Base game")], [EXPANDED_ROSTER, text("With expansions")]], profile);
    ui.profileHint.textContent = !expanded ? text("Default rules · No optional DLC")
      : imported ? text("Undo the import before switching rosters.")
      : profile === EXPANDED_ROSTER ? text("Seven expansions · Default rules") : text("Default rules · No optional DLC");
    ui.retry.hidden = !loadFailed;
    ui.loadCountry.parentElement.hidden = !opening;
    if (!opening) {
      ui.openingSummary.textContent = text(loadFailed ? "Opening roster unavailable." : "Reading opening roster…");
      return;
    }
    const count = openingCounts.get(currentTag()) || 0;
    const total = opening.divisions.length;
    const missing = opening.divisions.filter(row => !index.byId.has(row.id));
    const loaded = count && !missing.some(row => row.nationTag === currentTag());
    const key = [currentTag(), profile, loaded].join("/");
    if (lastLoadedTag !== key) {
      ui.opening.open = !loaded;
      lastLoadedTag = key;
    }
    ui.opening.querySelector("summary").textContent = loaded ? text("Opening loaded · {count}", { count }) : text("Opening roster");
    ui.openingSummary.textContent = text("Opening roster · {country} {count} / {total}", { country: currentTag(), count, total });
    ui.loadCountry.disabled = busy || !missing.some(row => row.nationTag === currentTag());
    ui.loadAll.disabled = busy || !missing.length;
    ui.loadCountry.parentElement.hidden = !missing.length;
  }

  function refreshSelection(selected, units, busy) {
    const hq = index.hqs.get(editor().selectedHqId);
    const single = selected.length === 1 && !hq ? selected[0] : null;
    const active = !!selected.length || !!hq;
    const stack = editor().stackIds.map(id => index.byId.get(id)).filter(Boolean);
    const choosingStation = !active && stack.length > 1;
    ui.stack.hidden = stack.length < 2;
    if (choosingStation) ui.start.after(ui.stack);
    else if (ui.stack.parentNode !== ui.selection) ui.restorePositions.before(ui.stack);
    if (!ui.stack.hidden) {
      const sites = renderStationList(ui.stackList, stack, state, t);
      ui.stackTitle.textContent = sites === 1 ? text("Stack · {count} divisions", { count: stack.length })
        : text("{divisions} div · {stations} sites", { divisions: stack.length, stations: sites });
      ui.selectStack.hidden = sites !== 1;
    }
    ui.start.hidden = active || busy;
    ui.start.textContent = text(choosingStation ? "Choose a station or division to inspect its country."
      : units.length ? "Select a division or a headquarters. Shift-click to select more."
      : hasOpeningRoster(scenarioId) ? "Load an opening roster or place a division on the map." : "Place a division to begin.");
    ui.selection.hidden = !active;
    ui.remove.hidden = !selected.length;
    ui.remove.disabled = busy;
    ui.place.disabled = busy || !currentTag();
    ui.pending.hidden = !pickToken;
    const selectionChanged = single !== displayedUnit;
    if (selectionChanged) {
      displayedUnit = single;
      ui.unitName.value = single?.label || "";
      ui.editUnit.open = false;
    }
    ui.editUnit.hidden = !single;
    const types = DIVISION_PRESETS.map(preset => [preset.id, text(preset.label)]);
    syncChoices(ui.newType, types, ui.newType.value || "inf");
    if (!active) return;
    const ready = selected.filter(row => row.anchor).length;
    const view = editor();
    const reports = hq ? index.members.get(hq.id) || [] : [];
    showInspectorSymbol(ui.insignia, state, single, hq, reports.length);
    const matchIds = new Set(filtered.map(unit => unit.id));
    const matches = reports.filter(unit => matchIds.has(unit.id));
    ui.back.hidden = !hq || !inspecting.length;
    ui.selectReports.hidden = !reports.length;
    ui.matchReports.hidden = !matches.length || reports.length === matches.length;
    ui.selectReports.textContent = text("Select all {count} reports", { count: reports.length });
    ui.matchReports.textContent = text("Select {count} matches", { count: matches.length });
    ui.selectReports.disabled = ui.matchReports.disabled = busy;
    renderReportDuties(ui.reportDuties, reports, state, t, busy, (members, frontId, section) => {
      setDivisionEditor({ ...cleared, selectedIds: members.map(row => row.id), frontId: frontId || "",
        frontSection: Math.max(0, section), editingFront: false });
    });
    ui.selectionName.textContent = hq ? hqDisplayName(hq, view.nameStyle)
      : single ? divisionDisplayName(single, view.nameStyle) : text("{count} divisions selected", { count: selected.length });
    ui.location.textContent = single ? [types.find(([id]) => id === single.presetId)?.[1], unitLocation(single, state, t)].filter(Boolean).join(" · ")
      : text("{placed} placed · {waiting} awaiting placement", { placed: ready, waiting: selected.length - ready });
    if (hq) ui.location.textContent = [text(HQ_LABELS[hq.level]), hq.commander,
      text("{count} divisions", { count: reports.length }), hq.anchor && unitLocation(hq, state, t)].filter(Boolean).join(" · ");
    const path = single ? commandPath(single, index) : hq ? commandPath({ hqId: hq.parentId }, index) : [];
    ui.chain.replaceChildren();
    if (!path.length && single) ui.chain.textContent = text("Unassigned");
    for (const row of path) {
      const link = element("button", "division-parent-link", hqDisplayName(row, view.nameStyle));
      link.type = "button";
      link.dataset.parentId = row.id;
      if (ui.chain.childElementCount) ui.chain.append(" › ");
      ui.chain.append(link);
    }
    const front = single && state.operationalLines.find(line => line.id === single.frontId);
    const section = front?.divisionSections?.find(row => row.id === single.frontSectionId);
    ui.assigned.textContent = [front ? text("Frontline") + " · " + (front.label || front.id) : "",
      section?.label, single?.pinned ? text("Pinned") : ""].filter(Boolean).join(" · ");
    ui.move.disabled = !selected.length || busy;
    ui.locate.disabled = hq ? !hq.anchor && !reports.some(unit => unit.anchor) : !ready;
    ui.reveal.hidden = !single && !hq;
    ui.pin.hidden = !ready;
    ui.pin.disabled = busy;
    const release = ready && !selected.some(unit => unit.anchor && !unit.pinned);
    ui.pin.textContent = text(release ? "Release positions" : "Pin positions") + (ready > 1 ? " · " + ready : "");
    ui.pin.setAttribute("aria-pressed", String(!!release));
    const restorable = openingPositionChanges(selected, openingById, scenarioId, profile);
    ui.restorePositions.hidden = !restorable.size;
    ui.restorePositions.disabled = busy;
    ui.restorePositions.textContent = text("Restore opening positions") + " (" + restorable.size + ")";
    if (single) {
      syncChoices(ui.unitType, types, selectionChanged ? single.presetId : ui.unitType.value);
    }
    restoreRow = compareOpening({ state, ui, t, single, hq, index, openingById, openingHqs, scenarioId, profile, types, busy });
  }

  function refreshPreferences() {
    const view = normalizeAnnotationView(state.annotationView);
    const preferences = {
      mapLevel: view.divisionMapLevel, showHQ: view.showDivisionHQ,
      nameStyle: view.divisionNames || (state.currentLanguage === "zh" ? "zh" : "original"),
    };
    if (Object.keys(preferences).some(key => editor()[key] !== preferences[key])) {
      patch(preferences);
      setStrategicOverlayDirtyState(state, "unitCountersDirty", true);
    }
    syncChoices(ui.mapLevel, [["division", text("Division stations")], ["auto", text("Command by zoom")],
      ...Object.entries(HQ_LABELS).map(([level, key]) => [level, text(key)])], view.divisionMapLevel);
    syncChoices(ui.names, [["", text("Follow interface language")], ["original", text("Original names")],
      ["zh", text("Chinese names")], ["dual", text("Bilingual names")]], view.divisionNames);
    syncChoices(ui.moveMode, [["gather", text("Gather at one station")], ["translate", text("Keep relative positions")]], editor().moveMode);
    ui.exact.checked = editor().exactPlacement;
    ui.showHQ.checked = view.showDivisionHQ;
  }

  function updatePreferences(changes) {
    const snapshot = () => captureHistoryState({ strategicOverlay: ["annotationView"] });
    const before = snapshot();
    state.annotationView = normalizeAnnotationView({ ...state.annotationView, ...changes });
    pushHistoryEntry({ kind: "annotation-visibility", before, after: snapshot() });
    markDirty("annotation-visibility");
    setDivisionEditor({});
  }

  function refresh() {
    if (!inPanel) return;
    if (editorSession !== editor() || state.activeScenarioId !== scenarioId) beginSession();
    const restored = importedRosterProfile(state);
    if (restored && restored !== profile) switchProfile(restored);
    if (cachedUnits !== state.divisions || cachedHqs !== state.headquarters) {
      index = indexForces(state);
      cachedUnits = state.divisions;
      cachedHqs = state.headquarters;
    }
    refreshCountry();
    refreshPreferences();
    const nationTag = currentTag();
    if (rosterTag !== nationTag) {
      resetFilters();
      rosterTag = nationTag;
    }
    const validHq = index.hqs.get(editor().selectedHqId);
    const selected = validHq ? editor().inspectingHq ? [] : index.members.get(validHq.id) || [] :
      editor().selectedIds.map(id => index.byId.get(id)).filter(unit => unit?.nationTag === nationTag);
    if (validHq || editor().selectedHqId || selected.length !== editor().selectedIds.length) {
      patch({ selectedIds: selected.map(unit => unit.id), selectedHqId: validHq?.id || "" });
    }
    if (editor().frontId && !state.operationalLines.some(line => line.id === editor().frontId && isFront(line))) patch({ frontId: "" });
    if (pickToken && (pickToken.revision !== state.divisions || pickToken.nationTag !== nationTag
      || pickToken.hqId !== editor().selectedHqId || pickToken.frontId !== editor().frontId
      || pickToken.ids.length !== selected.length || selected.some((unit, i) => unit.id !== pickToken.ids[i]))) {
      cancelPick();
      requestRender("division-target-changed");
    }
    const units = state.divisions.filter(unit => unit.nationTag === nationTag);
    const busy = !!(pickToken || state.startupReadonly || state.scenarioApplyInFlight || state.operationalLineEditor.active
      || state.operationGraphicsEditor.active || editor().borderPicking);
    locked = busy;
    ui.country.disabled = busy;
    refreshOpening(busy);
    ui.counts.textContent = text("{total} divisions · {waiting} awaiting placement", {
      total: units.length, waiting: units.filter(unit => !unit.anchor).length,
    });
    const filters = [["all", text("All divisions")], ["reserve", text("Awaiting placement")],
      ["unassigned", text("Unassigned")], ["noFront", text("Without a front")], ["pinned", text("Pinned")]];
    if (editor().frontId) filters.push(["front", text("On this front")]);
    syncChoices(ui.status, filters, filters.some(([id]) => ui.status.value === id) ? ui.status.value : "all");
    filtered = filteredUnits(units, index, ui.search.value, ui.status.value, editor().frontId, unit => unitLocation(unit, state, t));
    const visibleIds = new Set(filtered.map(row => row.id));
    const hiddenCount = selected.filter(row => !visibleIds.has(row.id)).length;
    ui.scope.textContent = [text("{count} selected", { count: selected.length }),
      hiddenCount ? text("{count} filtered out", { count: hiddenCount }) : "",
      filtered.length !== units.length ? filtered.length + "/" + units.length : ""].filter(Boolean).join(" · ");
    roster.render({ units, filtered, index, mode, nationTag });
    refreshSelection(selected, units, busy);
    commands.refresh({ selected, index, units, nationTag, busy });
    fronts.refresh({ selected, nationOptions: available, busy });
    plans.refresh({ index, busy });
    dock.refresh({ units, selected, hiddenCount, busy });
    stationCard.refresh(index, busy);
    if (editor().openStationId) patch({ openStationId: "" });
    const target = editor().selectedHqId || (selected.length === 1 ? selected[0].id : "");
    if (target && target !== lastRevealed && !busy && document.activeElement !== ui.search) {
      roster.reveal(target, !!validHq);
    }
    lastRevealed = target;
  }

  function navigate(key) {
    const next = key === "divisions";
    if (next === inPanel) return;
    inPanel = next;
    dock.show(next);
    if (next) {
      const territory = document.getElementById("workspaceTerritoryBtn");
      if (territory?.getAttribute("aria-expanded") === "true") territory.click();
      if (document.body.classList.contains("frontline-mode-active")) document.getElementById("editorStrategicModeBtn")?.click();
      if (state.currentTool !== "select" || state.brushModeEnabled) {
        callRuntimeHook(state, "runToolSelectionFn", "select", { dismissHint: false });
      }
      mapRenderer.cancelActiveStrategicInteractionModes();
      patch({ active: true });
      if (editor().frontId && !state.operationalLineEditor.selectedId) mapRenderer.selectOperationalLineById(editor().frontId);
      refresh();
    } else {
      cancelPick();
      fronts.cancelPicking();
      transfer.reset();
      stationCard.dismiss();
      hoverDivision(null);
      if (state.operationGraphicsEditor.active) mapRenderer.cancelOperationGraphicDraw();
      if (state.operationGraphicsEditor.selectedId) mapRenderer.selectOperationGraphicById("");
      patch({ active: false, editingFront: false, preview: null, editingPlan: false, selectionShape: "",
        planDraft: null, planHighlightIds: [], planId: "", borderPicking: false });
      ui.lineEditor.open = false;
      if (state.operationalLineEditor.active) mapRenderer.cancelOperationalLineDraw();
      if (state.operationalLineEditor.selectedId) mapRenderer.selectOperationalLineById("");
    }
    setStrategicOverlayDirtyState(state, "operationalLinesDirty", true);
    setStrategicOverlayDirtyState(state, "operationGraphicsDirty", true);
    setStrategicOverlayDirtyState(state, "unitCountersDirty", true);
    requestRender("division-panel");
  }

  ui.rosterTab.addEventListener("click", () => setMode("list"));
  ui.commandTab.addEventListener("click", () => setMode("tree"));
  ui.country.addEventListener("change", () => {
    cancelPick();
    setDivisionEditor({ ...cleared, nationTag: ui.country.value, mapFilter: ui.filter.checked ? ui.country.value : "" });
  });
  ui.filter.addEventListener("change", () => setDivisionEditor({ mapFilter: ui.filter.checked ? currentTag() : "" }));
  ui.profile.addEventListener("change", () => {
    if (importedRosterProfile(state) || !hasExpandedRoster(scenarioId)) return;
    switchProfile(ui.profile.value);
    refresh();
  });
  ui.retry.addEventListener("click", () => { fetchOpening(); refresh(); });
  ui.loadCountry.addEventListener("click", () => importOpening(false));
  ui.loadAll.addEventListener("click", () => importOpening(true));
  ui.search.addEventListener("input", refresh);
  ui.status.addEventListener("change", refresh);
  ui.selectAll.addEventListener("click", () => selectMany(filtered));
  for (const button of [ui.clear, ui.deselect]) button.addEventListener("click", () => setDivisionEditor(cleared));
  ui.legend.addEventListener("click", () => {
    ui.legendContent.hidden = !ui.legendContent.hidden;
    ui.legend.setAttribute("aria-expanded", String(!ui.legendContent.hidden));
    if (!ui.legendContent.hidden) updateSymbolKey(ui.symbolKey, state, t);
  });
  ui.selectStack.addEventListener("click", () => setDivisionEditor({ selectedIds: editor().stackIds, selectedHqId: "" }));
  ui.names.addEventListener("change", () => updatePreferences({ divisionNames: ui.names.value }));
  ui.showHQ.addEventListener("change", () => updatePreferences({ showDivisionHQ: ui.showHQ.checked }));
  ui.mapLevel.addEventListener("change", () => updatePreferences({ divisionMapLevel: ui.mapLevel.value }));
  ui.exact.addEventListener("change", () => setDivisionEditor({ exactPlacement: ui.exact.checked }));
  ui.moveMode.addEventListener("change", () => setDivisionEditor({ moveMode: ui.moveMode.value }));
  ui.pin.addEventListener("click", () => {
    const ids = editor().selectedIds.filter(id => index.byId.get(id)?.anchor);
    const pinned = ids.some(id => !index.byId.get(id).pinned);
    commitForces(pinned ? "pin-divisions" : "unpin-divisions", changeDivisions(state, ids, { pinned }));
  });
  ui.restoreIdentity.addEventListener("click", () => {
    if (restoreRow) commitForces(editor().selectedHqId ? "restore-command" : "restore-force-identity", restoreRow);
  });
  ui.selectReports.addEventListener("click", () => selectHq(editor().selectedHqId, true));
  ui.matchReports.addEventListener("click", () => {
    const reports = new Set(index.members.get(editor().selectedHqId) || []);
    selectMany(filtered.filter(unit => reports.has(unit)));
  });
  ui.chain.addEventListener("click", event => {
    const id = event.target.closest("[data-parent-id]")?.dataset.parentId;
    if (id) selectHq(id);
  });
  ui.back.addEventListener("click", () => {
    const last = inspecting.pop();
    if (!last) return;
    const { mode: previousMode, search, status, scroll, listScroll, ...selection } = last;
    mode = previousMode;
    ui.search.value = search;
    ui.status.value = status;
    setDivisionEditor(selection);
    if (left.parentElement) left.parentElement.scrollTop = scroll || 0;
    ui.list.scrollTop = listScroll;
  });
  ui.reveal.addEventListener("click", () => {
    const hq = editor().selectedHqId;
    if (hq) mode = "tree";
    ui.search.value = "";
    ui.status.value = "all";
    refresh();
    roster.reveal(hq || editor().selectedIds[0], !!hq);
  });
  function visible(unit) {
    const p = divisionScreenPoint(unit.anchor);
    return p && p[0] > 28 && p[1] > 48 && p[0] < state.width - 28 && p[1] < state.height - 110;
  }
  for (const container of [ui.list, ui.stackList, stationCard.list]) {
    container.addEventListener("change", event => {
      const unit = index.byId.get(event.target.dataset.unitCheck);
      if (unit) return selectDivision(unit, true, container !== ui.list ? editor().stackIds : null);
      const hq = index.hqs.get(event.target.dataset.hqId);
      if (!hq) return;
      const reports = index.members.get(hq.id) || [];
      if (event.target.checked && !editor().selectedIds.length) return selectHq(hq.id, true);
      const ids = new Set(editor().selectedIds);
      for (const row of reports) {
        if (event.target.checked) ids.add(row.id);
        else ids.delete(row.id);
      }
      setDivisionEditor({ selectedIds: [...ids], selectedHqId: "", stackIds: [] });
    });
    container.addEventListener("click", event => {
      const row = event.target.closest("button");
      if (!row) return;
      const unit = index.byId.get(row.dataset.unitId);
      const additive = event.shiftKey || event.ctrlKey || event.metaKey;
      if (unit) {
        selectDivision(unit, additive, container !== ui.list ? editor().stackIds : null);
        if (!additive && container === ui.list && unit.anchor && (!visible(unit) || event.detail > 1)) focusUnits([unit]);
      } else if (row.dataset.inspectHq) {
        selectHq(row.dataset.inspectHq);
      } else if (row.dataset.station) {
        const stack = editor().stackIds.map(id => index.byId.get(id)).filter(unit => unit && stationKey(unit) === row.dataset.station);
        if (stack.length) setDivisionEditor({ ...cleared, nationTag: stack[0].nationTag,
          mapFilter: editor().mapFilter ? stack[0].nationTag : "", stackIds: stack.map(unit => unit.id), selectedIds: stack.map(unit => unit.id) });
      }
    });
    container.addEventListener("pointerover", event => {
      const unit = index.byId.get(event.target.closest("[data-unit-id]")?.dataset.unitId);
      if (unit) hoverDivision(unit);
    });
    container.addEventListener("pointerout", event => {
      const row = event.target.closest("[data-unit-id]");
      if (row && !row.contains(event.relatedTarget)) hoverDivision(null);
    });
  }
  ui.locate.addEventListener("click", () => {
    const hq = index.hqs.get(editor().selectedHqId);
    if (hq?.anchor) focusUnits([hq]);
    else focusUnits(hq ? index.members.get(hq.id) || [] : editor().selectedIds.map(id => index.byId.get(id)).filter(Boolean));
  });
  ui.place.addEventListener("click", () => pickPosition("place"));
  ui.move.addEventListener("click", () => pickPosition("move"));
  ui.placeHq.addEventListener("click", () => {
    if (!editor().showHQ) updatePreferences({ showDivisionHQ: true });
    pickPosition("hq");
  });
  ui.clearHq.addEventListener("click", () => moveHeadquarters(editor().selectedHqId, null));
  ui.restorePositions.addEventListener("click", () => {
    const units = editor().selectedIds.map(id => index.byId.get(id)).filter(Boolean);
    const moves = openingPositionChanges(units, openingById, scenarioId, profile);
    if (commitForces("restore-division-positions", applyStationChanges(state.divisions, moves), { stackIds: [] })) {
      focus([...moves.values()].map(({ lon, lat }) => [lon, lat]));
    }
  });
  ui.cancelPick.addEventListener("click", () => cancelMapPointPick());
  ui.saveUnit.addEventListener("click", () => {
    const changes = changeDivisions(state, editor().selectedIds, { label: ui.unitName.value, presetId: ui.unitType.value });
    if (commitForces("update-division", changes)) ui.editUnit.open = false;
  });
  ui.remove.addEventListener("click", async () => {
    const session = editor(), ids = session.selectedIds, before = state.divisions;
    if (!ids.length || !(await confirm("Remove divisions", "Remove the selected divisions from this project?"))) return;
    if (inPanel && session === editor() && state.divisions === before) {
      commitForces("remove-divisions", changeDivisions(state, ids, { remove: true }), cleared);
    }
  });
  return { refresh, navigate };
}
