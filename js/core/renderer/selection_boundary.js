// isPassive marks coverage-only parcels (shell fallbacks) that no selection can name.
// With adoptPassive, such a parcel joins the selection when more of its shared
// boundary lies on members than on other parcels, so it does not get its own outline.
export function createSelectionBoundaryIndex(graph, options) {
  return createSelectionBoundaryBuilder(graph, options).finish();
}

// Synchronous callers can finish the same partially prepared index on demand.
export function createSelectionBoundaryBuilder(graph, options) {
  const steps = buildIndex(graph, options);
  let index = null;
  function advance(more) {
    do {
      const step = steps.next();
      if (step.done) index = step.value;
    } while (!index && more());
    return index;
  }
  return {
    advance: more => index || advance(more),
    finish: () => index || advance(() => true),
  };
}

function* buildIndex(graph, { resolveSourceFeatureId = id => id, isPassive = () => false } = {}) {
  const sourceIds = [];
  const passiveFlags = new Uint8Array(graph.featureIds.length);
  for (let i = 0; i < graph.featureIds.length; i++) {
    const id = resolveSourceFeatureId(graph.featureIds[i], i, graph.featureIds);
    sourceIds.push(id);
    if (id !== undefined && isPassive(id)) passiveFlags[i] = 1;
    if ((i & 511) === 511) yield;
  }
  const gapNeighbours = new Map();
  const gaps = graph.coast?.selectionGaps || [];
  for (let i = 0; i < gaps.length; i += 2) {
    if ((i & 1023) === 1022) yield;
    const point = gaps[i];
    if (!gapNeighbours.has(point)) gapNeighbours.set(point, []);
    gapNeighbours.get(point).push(sourceIds[gaps[i + 1]]);
  }
  const incident = new Map();
  const arcs = [];
  function add(mesh, arc, left, right, overlap = false) {
    const index = arcs.length;
    arcs.push({ mesh, arc, left, right, overlap });
    link(left, index);
    if (left !== right) link(right, index);
  }
  function link(id, index) {
    if (id === undefined) return;
    const list = incident.get(id);
    if (list) list.push(index);
    else incident.set(id, [index]);
  }
  // Prepare shell adjacency in the same bounded slices as the incident
  // index. A first marquee no longer walks every arc on pointer-up.
  const passive = new Map();
  function linkShell(id, other, length, otherPassive) {
    if (!passive.has(id)) passive.set(id, []);
    passive.get(id).push([other, length, otherPassive]);
  }
  for (let arc = 0; arc < graph.offsets.length - 1; arc++) {
    if ((arc & 511) === 511) yield;
    const a = graph.owners[arc * 2], b = graph.owners[arc * 2 + 1];
    const left = sourceIds[a], right = sourceIds[b];
    add(graph, arc, left, right);
    if (left !== right && (passiveFlags[a] || passiveFlags[b])) {
      let length = 0;
      for (let point = graph.offsets[arc] + 1; point < graph.offsets[arc + 1]; point++) {
        length += Math.hypot(graph.coordinates[point * 2] - graph.coordinates[point * 2 - 2],
          graph.coordinates[point * 2 + 1] - graph.coordinates[point * 2 - 1]);
      }
      if (passiveFlags[a]) linkShell(left, right, length, passiveFlags[b]);
      if (passiveFlags[b]) linkShell(right, left, length, passiveFlags[a]);
    }
  }
  if (graph.coast) for (let arc = 0; arc < graph.coast.offsets.length - 1; arc++) {
    if ((arc & 511) === 511) yield;
    add(graph.coast, arc, sourceIds[graph.coast.coastOwners[arc]], undefined);
  }
  if (graph.overlap) for (let arc = 0; arc < graph.overlap.offsets.length - 1; arc++) {
    if ((arc & 511) === 511) yield;
    add(graph.overlap, arc, sourceIds[graph.overlap.overlapOwners[arc]], sourceIds[graph.overlap.overlapCoverers[arc]], true);
  }
  function adopt(members) {
    for (let changed = true; changed;) {
      changed = false;
      for (const [id, neighbours] of passive) {
        if (members.has(id)) continue;
        let inside = 0, outside = 0;
        for (const [other, length, otherPassive] of neighbours) {
          if (members.has(other)) inside += length;
          else if (!otherPassive) outside += length;
        }
        if (inside > outside) { members.add(id); changed = true; }
      }
    }
  }
  let lastSignature, lastResult;
  return {
    getBoundaryLines(memberIdSet, { adoptPassive = false, countryOutline = false } = {}) {
      const members = new Set(memberIdSet);
      const signature = JSON.stringify([adoptPassive, countryOutline, ...[...members].sort()]);
      if (signature === lastSignature) return lastResult;
      if (adoptPassive && members.size) adopt(members);
      const candidates = new Set();
      for (const id of members) for (const arc of incident.get(id) || []) candidates.add(arc);
      const coordinates = [];
      for (const index of candidates) {
        const { mesh, arc, left, right, overlap } = arcs[index];
        if (overlap && !members.has(left)) continue;
        if (members.has(left) === members.has(right)) continue;
        let line = [];
        for (let point = mesh.offsets[arc]; point < mesh.offsets[arc + 1]; point++) {
          const opposite = countryOutline && mesh === graph.coast && gapNeighbours.get(point);
          if (opposite && opposite.every(id => members.has(id))) {
            if (line.length > 1) coordinates.push(line);
            line = [];
          }
          line.push([mesh.coordinates[point * 2], mesh.coordinates[point * 2 + 1]]);
        }
        if (line.length > 1) coordinates.push(line);
      }
      lastSignature = signature;
      lastResult = coordinates.length ? { type: 'MultiLineString', coordinates } : null;
      return lastResult;
    },
  };
}
