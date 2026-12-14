// The ordered list is authoritative. Display may include a parcel that
// cannot be painted; edit commands supply the stricter interaction policy.
export function readDevSelectionIds(state, eligible = Boolean) {
  const ids = new Set();
  for (const value of Array.isArray(state.devSelectionOrder) ? state.devSelectionOrder : []) {
    const id = String(value || "").trim();
    if (!id || ids.has(id)) continue;
    const feature = state.landIndex?.get(id);
    if (feature && eligible(feature, id)) ids.add(id);
  }
  return [...ids];
}

// Imports and transaction rollback already own a matching snapshot. Restoring
// it must preserve object identity, even before the destination index exists.
export function restoreDevSelectionSnapshot(state, snapshot) {
  if (Object.hasOwn(snapshot, "devSelectionOrder")) state.devSelectionOrder = snapshot.devSelectionOrder;
  if (Object.hasOwn(snapshot, "devSelectionFeatureIds")) state.devSelectionFeatureIds = snapshot.devSelectionFeatureIds;
}

export function resetDevSelectionState(state) {
  restoreDevSelectionSnapshot(state, { devSelectionOrder: [], devSelectionFeatureIds: new Set() });
  state.devClipboardFallbackText = "";
  state.devSelectionOverlayDirty = true;
}

function nextSelection(state, operation, values, eligible) {
  const existing = operation === "clear" ? [] : readDevSelectionIds(state, eligible);
  const ids = new Set(existing);
  let added = 0;
  let limitReached = null;
  if (operation === "remove-last") {
    ids.delete(existing.at(-1));
  } else if (operation === "add" || operation === "toggle") {
    const limit = Math.max(1, Number(state.devSelectionLimit) || 2000);
    for (const value of values) {
      const id = String(value || "").trim();
      if (!id) continue;
      if (ids.has(id)) {
        if (operation === "toggle") ids.delete(id);
        continue;
      }
      const feature = state.landIndex?.get(id);
      if (!feature || !eligible(feature, id)) continue;
      if (ids.size >= limit) {
        limitReached = limit;
        break;
      }
      ids.add(id);
      added++;
    }
  } else if (operation !== "clear" && operation !== "revalidate") {
    throw new Error("Unknown selection operation: " + operation);
  }
  return { ids, added, limitReached };
}

export function changeDevSelection(state, operation, values = [], eligible = Boolean) {
  const { ids, added, limitReached } = nextSelection(state, operation, values, eligible);
  const order = [...ids];
  const previous = state.devSelectionOrder;
  const changed = !Array.isArray(previous) || previous.length !== order.length
    || order.some((id, index) => previous[index] !== id);
  const indexed = state.devSelectionFeatureIds;
  if (changed) {
    restoreDevSelectionSnapshot(state, { devSelectionOrder: order, devSelectionFeatureIds: ids });
    state.devClipboardFallbackText = "";
    state.devSelectionOverlayDirty = true;
  } else if (!(indexed instanceof Set) || indexed.size !== ids.size || order.some(id => !indexed.has(id))) {
    // Repair an inconsistent lookup without invalidating an unchanged overlay.
    state.devSelectionFeatureIds = ids;
  }
  return { changed, added, limitReached };
}
