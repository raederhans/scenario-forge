const radians = Math.PI / 180;
const endpoint = ([x, y]) => Math.round(x * 10000) + "," + Math.round(y * 10000);
export function attachTransportCorridors(collection, object) {
  if (object.corridor_index && object.corridor_len_hm) {
    const corridors = object.corridor_len_hm.map(length => ({ radians: length / 63710.088 }));
    collection.features.forEach((feature, i) => { feature.corridor = corridors[object.corridor_index[i]]; });
  }
  return collection;
}

function angularLength(coords) {
  let length = 0;
  for (let i = 1; i < coords.length; i++) {
    const [x, y] = coords[i], [u, v] = coords[i - 1];
    const dx = ((x - u + 540) % 360 - 180) * Math.cos((y + v) * radians / 2);
    length += Math.hypot(dx, y - v) * radians;
  }
  return length;
}

const eraNetworks = new WeakMap();
export function getEraRailNetwork(collection) {
  if (eraNetworks.has(collection)) return eraNetworks.get(collection);
  const nodes = new Map(), tracks = [], stations = [];
  function node(coords) {
    const key = endpoint(coords);
    if (!nodes.has(key)) nodes.set(key, { coords, links: [], level: 0, degree: 0 });
    return nodes.get(key);
  }
  for (const f of collection.features) {
    if (f.properties?.kind === "supply_node") {
      node(f.geometry.coordinates).station = f;
    } else if (f.properties?.kind === "railway") {
      const coords = f.geometry.coordinates, level = f.properties.level || 1;
      const a = node(coords[0]), b = node(coords.at(-1));
      const track = { a, b, level, feature: f, length: angularLength(coords) };
      for (const n of [a,b]) { n.level = Math.max(n.level, level); n.degree++; }
      tracks.push(track);
    }
  }
  // 在优先高等级的生成森林中修剪无枢纽的叶枝，保留枢纽之间确需的低级连接。
  function root(n) {
    while (n.parent) { if (n.parent.parent) n.parent = n.parent.parent; n = n.parent; }
    return n;
  }
  for (const track of tracks.sort((a,b) => b.level-a.level || a.length-b.length)) {
    const a = root(track.a), b = root(track.b);
    if (a === b) continue;
    a.parent = b;
    track.connector = true;
    track.a.links.push(track); track.b.links.push(track);
  }
  const leaves = [];
  for (const n of nodes.values()) {
    n.terminal = n.level >= 3 || (!!n.station && n.degree >= 3);
    n.remaining = n.links.length;
    if (!n.terminal && n.remaining === 1) leaves.push(n);
    if (n.station) stations.push({ ...n.station, properties: { ...n.station.properties, importance_rank: n.terminal ? 3 : 2, hubDegree: n.degree } });
  }
  while (leaves.length) {
    const n = leaves.pop(), track = n.links.find(link => link.connector);
    if (!track) continue;
    track.connector = false;
    const other = track.a === n ? track.b : track.a;
    if (--other.remaining === 1 && !other.terminal) leaves.push(other);
  }
  const network = { lines: { features: tracks.map(t => ({ ...t.feature, properties: { ...t.feature.properties,
    class: t.level >= 3 ? "mainline" : "regional", level: t.level, hubConnector: !!t.connector } })) }, stations: { features: stations } };
  eraNetworks.set(collection, network);
  return network;
}
