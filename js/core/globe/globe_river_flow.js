const DEG = Math.PI / 180;
const KM = 6371 * DEG;

// Gates are the last points in the mapped inland rivers. The port
// coordinates identify the seaward ends of the extra estuary channels.
// They also constrain the solver to this version of the source linework.
const BASINS = [
  {
    names: new Set(["Yangtze"]),
    gates: [[119.6063, 32.1969]],
    ports: [[121.8696, 31.6466], [121.9286, 31.3975], [121.9293, 31.2364]],
    // The source splits the trunk beside one lake and at Wuhan. Keep these
    // links explicit because nearby bends can belong to different channels.
    joins: [
      [[112.7888, 29.744], [112.7818, 29.744]],
      [[114.3032, 30.593], [114.2964, 30.5869]],
    ],
  },
  {
    names: new Set(["Amazon"]),
    gates: [[-52.7118, -1.5838]],
    ports: [[-50.4653, .5494], [-49.9557, .4281], [-49.7467, -.1751]],
    joins: [],
  },
  {
    names: new Set(["Nile", "White Nile", "Blue Nile", "Rosetta Branch", "Damietta Branch"]),
    gates: [[30.3985, 31.4434], [31.8447, 31.5253]],
    ports: [],
    joins: [
      [[31.3657, 2.1929], [31.3667, 2.1934]],
      [[32.4901, 15.6345], [32.4889, 15.6326]], // Khartoum confluence
      [[31.0906, 21.6092], [32.8794, 23.9877]], // Lake Nasser, omitted by the river renderer
    ],
  },
];

const flowCache = new WeakMap();

function distanceKm(a, b) {
  const dx = ((b[0] - a[0] + 540) % 360 - 180) * Math.cos((a[1] + b[1]) * DEG / 2);
  return KM * Math.hypot(dx, b[1] - a[1]);
}

function nearest(nodes, point, maxKm) {
  let match;
  for (const node of nodes) {
    const distance = distanceKm(node.point, point);
    if (distance < maxKm) {
      maxKm = distance;
      match = node;
    }
  }
  return match;
}

// Each supported basin has a few dozen reaches. Scan the remaining nodes
// for the lowest cost instead of building a heap or a graph for all rivers.
function distances(nodes, roots) {
  const settled = new Set();
  const values = new Map(roots.map(root => [root, 0]));
  while (true) {
    let node, best = Infinity;
    for (const candidate of nodes) {
      const cost = values.get(candidate) ?? Infinity;
      if (!settled.has(candidate) && cost < best) {
        node = candidate;
        best = cost;
      }
    }
    if (!node) return values;
    settled.add(node);
    for (const [target, length] of node.neighbors) {
      const cost = best + length;
      if (cost < (values.get(target) ?? Infinity)) values.set(target, cost);
    }
  }
}

function buildGraph(lines, joins) {
  const nodes = [];
  const connect = (a, b, length) => {
    if (!a || !b || a === b || !length) return;
    a.neighbors.push([b, length]);
    b.neighbors.push([a, length]);
  };
  function at(point) {
    // Exact and sub-100-metre splits occur where consecutive Natural Earth
    // reaches were exported separately. Keep bends and islands independent.
    const known = nearest(nodes, point, .09);
    if (known) return known;
    const node = { point, neighbors: [] };
    nodes.push(node);
    return node;
  }
  const edges = lines.map(line => {
    const { coordinates } = line;
    const from = at(coordinates[0]), to = at(coordinates.at(-1));
    let length = 0;
    for (let i = 1; i < coordinates.length; i++) length += distanceKm(coordinates[i - 1], coordinates[i]);
    connect(from, to, length);
    return { line, from, to, length };
  });
  for (const [from, to] of joins) connect(nearest(nodes, from, .2), nearest(nodes, to, .2), distanceKm(from, to));
  return { nodes, edges };
}

function gradient(costs, from, to, length) {
  const difference = costs.get(from) - costs.get(to);
  if (!Number.isFinite(difference) || Math.abs(difference) < Math.min(.09, length * .1)) return 0;
  return Math.sign(difference);
}

function solveBasin(lines, basin, output) {
  const inland = lines.filter(line => !line.estuary);
  const graph = buildGraph(inland, basin.joins);
  const gates = basin.gates.map(point => nearest(graph.nodes, point, 2)).filter(Boolean);
  if (!gates.length) return;
  const sea = distances(graph.nodes, gates);
  for (const { line, from, to, length } of graph.edges) {
    if (from === to) continue;
    const direction = gradient(sea, from, to, length);
    // A reach that uses its full length toward a gate is a downstream path
    // in the tree. Side loops that pass between two near-equal nodes stay
    // undirected unless the estuary solver independently validates them.
    if (direction && Math.abs(sea.get(from) - sea.get(to)) >= length - .09) output.set(line, direction);
  }

  const tidal = buildGraph(lines.filter(line => line.estuary), []);
  if (!tidal.edges.length) return;
  const inlets = gates.map(gate => nearest(tidal.nodes, gate.point, .09)).filter(Boolean);
  // The lower Nile remains directed past the mapped tip if an extension
  // joined it to the current scenario's sea polygon.
  if (!basin.ports.length) {
    for (const { line, from, to } of tidal.edges) {
      if (line.id?.endsWith(":outlet") && inlets.includes(from)) output.set(line, 1);
      else if (line.id?.endsWith(":outlet") && inlets.includes(to)) output.set(line, -1);
    }
    return;
  }
  const outlets = basin.ports.map(point => nearest(tidal.nodes, point, .2)).filter(Boolean);
  const land = distances(tidal.nodes, inlets), water = distances(tidal.nodes, outlets);
  for (const { line, from, to, length } of tidal.edges) {
    const direction = gradient(water, from, to, length);
    // Both observations must agree. Tidal shortcuts or symmetrical side
    // channels can be ambiguous even if they reach the sea.
    if (direction && direction === gradient(land, to, from, length)) output.set(line, direction);
  }
}

// The snapshot and its reaches are immutable. Compute once per snapshot,
// and leave custom, clipped, and unvalidated river networks undirected.
export function riverFlowDirections(rivers) {
  if (rivers?.source !== "global") return null;
  let directions = flowCache.get(rivers);
  if (directions) return directions;
  directions = new WeakMap();
  for (const basin of BASINS) {
    const lines = rivers.lines.filter(line => line.classKind === "river" && line.coordinates?.length >= 2
      && basin.names.has(line.name_en || line.name));
    solveBasin(lines, basin, directions);
  }
  flowCache.set(rivers, directions);
  return directions;
}
