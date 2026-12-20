// Saved-project migration across political feature merges.
// The lineage lists applied merge plans in order; a plan with "scenarios"
// applies only there. A saved ID may be a source leaf or an earlier merged
// feature, so each resolves through every later merge to its final feature.

const isRecord = (value) => !!value && typeof value === "object" && !Array.isArray(value);

// A redirect retires one ID in the manifest's scenario. Follow chains but
// leave malformed cycles untouched; a source may still be valid elsewhere.
export function resolveFeatureRedirect(id, redirects) {
  if (!isRecord(redirects) || !Object.hasOwn(redirects, id)) return id;
  const seen = new Set();
  let current = id;
  while (Object.hasOwn(redirects, current)) {
    const next = redirects[current];
    if (typeof next !== "string" || !next || next.trim() !== next || next === current || seen.has(next)) return id;
    seen.add(current);
    current = next;
  }
  return current;
}

export function resolveFeatureMergeLineage(lineage, scenarioId = "", splits = {}, redirects = {}) {
  const next = new Map();
  const leaves = new Map();
  for (const plan of Array.isArray(lineage?.plans) ? lineage.plans : []) {
    if (Array.isArray(plan?.scenarios) && !plan.scenarios.includes(scenarioId)) continue;
    for (const [mergedId, members] of Object.entries(isRecord(plan?.groups) ? plan.groups : {})) {
      if (!Array.isArray(members)) continue;
      leaves.set(mergedId, new Set(members.flatMap((member) => [...(leaves.get(member) || [member])])));
      members.forEach((member) => next.set(member, mergedId));
    }
  }
  const resolve = (id) => {
    let current = id;
    while (next.has(current)) current = next.get(current);
    return current;
  };
  return { isMerged: (id) => next.has(id), resolve, leavesOf: (id) => leaves.get(id) || new Set([id]), splits, redirects };
}

// A merged feature takes a saved value only when the saved IDs cover all of its
// leaves with one identical value; anything else is dropped. Missing paint on a
// member means its default, not consent to copy a neighbour's edit.
// A member stays valid in the shared base topology after a scenario-scoped
// merge, so membership in this scenario's lineage decides, not ID validity.
export function migrateMergedFeatureProjectData(data, lineage, validFeatureIds, onDiscard, onPaintRemap) {
  const { isMerged, resolve, leavesOf, splits = {}, redirects = {} } = lineage;
  const counts = () => ({ migratedEntries: 0, droppedEntries: 0 });
  const summary = { visualOverrides: { ...counts(), createdEntries: 0 }, auxiliary: counts() };
  const { visualOverrides: visual, auxiliary } = summary;
  const isUsable = id => validFeatureIds.has(id) || splits[id]?.every(child => validFeatureIds.has(child));
  const redirectTargetOf = id => {
    if (typeof id !== "string") return null;
    const target = resolveFeatureRedirect(id, redirects);
    return target !== id && isUsable(target) ? target : null;
  };
  const targetOf = (id) => {
    if (typeof id !== "string" || !isMerged(id)) return null;
    const target = resolve(id);
    return isUsable(target) || redirectTargetOf(target) ? target : null;
  };
  const covers = (sources, target) => {
    const found = new Set(sources.flatMap((source) => [...leavesOf(source)]));
    return [...leavesOf(target)].every((leaf) => found.has(leaf));
  };
  const groupByTarget = (ids) => {
    const groups = new Map();
    ids.forEach((id) => {
      const target = targetOf(id);
      if (target) groups.set(target, [...(groups.get(target) || []), id]);
    });
    return groups;
  };

  function remapEntries(entries) {
    if (!isRecord(entries)) return entries;
    const groups = groupByTarget(Object.keys(entries));
    const moved = new Set([...groups.values()].flat());
    const result = Object.fromEntries(Object.entries(entries).filter(([id]) => !moved.has(id)));
    const created = new Set();
    for (const [target, sources] of groups) {
      const value = JSON.stringify(entries[sources[0]]);
      if (!Object.hasOwn(result, target) && covers(sources, target)
        && sources.every((source) => JSON.stringify(entries[source]) === value)) {
        result[target] = entries[sources[0]];
        onPaintRemap?.(target, sources);
        created.add(target);
        visual.migratedEntries += sources.length;
        visual.createdEntries += 1;
      } else {
        visual.droppedEntries += sources.length;
        sources.forEach(id => onDiscard?.(id, splits[target] || [target]));
      }
    }
    // Move reviewed one-to-one replacements before inheriting parent paint.
    // A current leaf wins over all aliases; conflicting old aliases are
    // ambiguous and may not depend on their order in a saved file.
    const aliases = new Map();
    for (const id of Object.keys(result)) {
      const target = redirectTargetOf(id);
      if (target) aliases.set(target, [...(aliases.get(target) || []), id]);
    }
    for (const [target, sources] of aliases) {
      const value = result[sources[0]];
      const canMove = !Object.hasOwn(result, target)
        && sources.every(id => JSON.stringify(result[id]) === JSON.stringify(value));
      for (const id of sources) {
        delete result[id];
        if (created.delete(id)) visual.createdEntries -= 1;
        else if (canMove) visual.migratedEntries += 1;
        else visual.droppedEntries += 1;
        if (!canMove) onDiscard?.(id, splits[target] || [target]);
      }
      if (canMove) {
        result[target] = value;
        onPaintRemap?.(target, sources);
        created.add(target);
        visual.createdEntries += 1;
      }
    }
    const nearestFirst = Object.entries(splits).sort(([a, aLeaves], [b, bLeaves]) =>
      aLeaves.length - bLeaves.length || b.length - a.length);
    for (const [source, children] of nearestFirst) {
      if (!Object.hasOwn(result, source)) continue;
      const createdBefore = visual.createdEntries;
      for (const child of children) {
        if (validFeatureIds.has(child) && !Object.hasOwn(result, child)) {
          result[child] = result[source];
          onPaintRemap?.(child, [source]);
          visual.createdEntries += 1;
        }
      }
      if (onPaintRemap && visual.createdEntries === createdBefore) onDiscard?.(source, children);
      delete result[source];
      visual.migratedEntries += 1;
      if (created.has(source)) {
        visual.migratedEntries -= 1;
        visual.createdEntries -= 1;
      }
    }
    return result;
  }
  function remapList(ids) {
    if (!Array.isArray(ids)) return ids;
    const groups = groupByTarget(ids);
    const moved = new Set([...groups.values()].flat());
    const result = ids.filter((id) => !moved.has(id));
    const saved = new Set(result);
    for (const [target, sources] of groups) {
      if (covers(sources, target)) {
        result.push(target);
        auxiliary.migratedEntries += sources.length;
      } else {
        auxiliary.droppedEntries += sources.length;
        sources.forEach(id => onDiscard?.(id, splits[target] || [target]));
      }
    }
    return [...new Set(result.flatMap((id) => {
      const target = redirectTargetOf(id) || id;
      if (target !== id || splits[target]) {
        if (saved.delete(id)) auxiliary.migratedEntries += 1;
      }
      return splits[target] ? splits[target].filter(child => validFeatureIds.has(child)) : [target];
    }))];
  }
  // A point anchor inside a member stays inside the merged feature.
  function remapAnchor(id) {
    const merged = targetOf(id) || id;
    const target = redirectTargetOf(merged) || merged;
    if (splits[target]) {
      auxiliary.droppedEntries += 1;
      onDiscard?.(id, splits[target]);
      return "";
    }
    if (target !== id) auxiliary.migratedEntries += 1;
    return target;
  }

  const result = { ...data, visualOverrides: remapEntries(data.visualOverrides) };
  if (isRecord(data.customPresets)) {
    result.customPresets = Object.fromEntries(Object.entries(data.customPresets).map(([country, presets]) => [
      country, Array.isArray(presets) ? presets.map((preset) => isRecord(preset) ? { ...preset, ids: remapList(preset.ids) } : preset) : presets,
    ]));
  }
  if (isRecord(data.specialZoneLayers)) {
    const zones = data.specialZoneLayers;
    result.specialZoneLayers = {
      ...zones,
      ...(Array.isArray(zones.layers) ? { layers: zones.layers.map((layer) => isRecord(layer)
        ? { ...layer, memberFeatureIds: remapList(layer.memberFeatureIds) } : layer) } : {}),
      ...(Array.isArray(zones.storySteps) ? { storySteps: zones.storySteps.map((step) => isRecord(step)
        ? { ...step, focusFeatureId: remapAnchor(step.focusFeatureId) } : step) } : {}),
    };
  }
  if (Array.isArray(data.unitCounters)) {
    result.unitCounters = data.unitCounters.map((counter) => !isRecord(counter) ? counter : {
      ...counter,
      ...(isRecord(counter.anchor) ? { anchor: { ...counter.anchor, featureId: remapAnchor(counter.anchor.featureId) } } : {}),
      ...(counter.layoutAnchor?.kind === "feature" ? { layoutAnchor: { ...counter.layoutAnchor, key: remapAnchor(counter.layoutAnchor.key) } } : {}),
    });
  }
  for (const key of ["divisions", "headquarters"]) {
    if (!Array.isArray(data[key]) || !data[key].some(row => isRecord(row?.anchor))) continue;
    result[key] = data[key].map((division) => !isRecord(division?.anchor) ? division : ({
      ...division,
      anchor: { ...division.anchor, featureId: remapAnchor(division.anchor.featureId) },
    }));
  }
  return { data: result, summary };
}

// Feature IDs a saved project references, to decide whether the lineage is needed.
export function collectProjectFeatureIds(data) {
  const ids = Object.keys(isRecord(data?.visualOverrides) ? data.visualOverrides : {});
  Object.values(isRecord(data?.customPresets) ? data.customPresets : {}).flat()
    .forEach((preset) => Array.isArray(preset?.ids) && ids.push(...preset.ids));
  (data?.specialZoneLayers?.layers || []).forEach((layer) => Array.isArray(layer?.memberFeatureIds) && ids.push(...layer.memberFeatureIds));
  (data?.specialZoneLayers?.storySteps || []).forEach((step) => ids.push(step?.focusFeatureId));
  (Array.isArray(data?.unitCounters) ? data.unitCounters : []).forEach((counter) => {
    ids.push(counter?.anchor?.featureId);
    if (counter?.layoutAnchor?.kind === "feature") ids.push(counter.layoutAnchor.key);
  });
  (Array.isArray(data?.divisions) ? data.divisions : []).forEach((division) => ids.push(division?.anchor?.featureId));
  (Array.isArray(data?.headquarters) ? data.headquarters : []).forEach((hq) => ids.push(hq?.anchor?.featureId));
  return ids.filter((id) => typeof id === "string" && id);
}
