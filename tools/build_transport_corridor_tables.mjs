import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import topojson from "../vendor/topojson-client.min.js";
import { getTransportOverviewLineFeatureClass } from "../js/core/transport_overview_visibility_policy.js";

const radians = Math.PI / 180;
const stationCell = ([lon, lat]) => Math.round(lon * 100) + "," + Math.round(lat * 100);

export function corridorTables(collection, family, hubCells) {
  const junctions = new Map();
  const vertexOwners = new Map();
  const parent = collection.features.map((_, i) => i);
  const lengths = new Float64Array(parent.length);
  function root(i) {
    while (parent[i] !== i) {
      parent[i] = parent[parent[i]];
      i = parent[i];
    }
    return i;
  }
  function join(a, b) {
    parent[root(a.index)] = root(b.index);
    a.joined = b.joined = true;
  }
  collection.features.forEach((feature, index) => {
    const type = getTransportOverviewLineFeatureClass(family, feature);
    const { geometry, properties } = feature;
    const lines = geometry.type === "MultiLineString" ? geometry.coordinates : [geometry.coordinates];
    for (const coords of lines) {
      if (coords.length < 2) continue;
      for (let i = 1; i < coords.length; i++) {
        const [x,y] = coords[i], [u,v] = coords[i-1];
        const dx = ((x-u+540)%360-180) * Math.cos((y+v)*radians/2);
        lengths[index] += Math.hypot(dx, y-v) * radians * 6371.0088;
      }
      if (!type) continue;
      if (hubCells) {
        // A junction can be an interior vertex after the through route has been merged.
        for (const [i, at] of coords.entries()) {
          const key = [type, Math.round(at[0]*10000), Math.round(at[1]*10000)].join("|");
          const interior = i > 0 && i < coords.length-1;
          const previous = vertexOwners.get(key);
          if (previous && previous.index !== index && (previous.interior || interior)) hubCells.add(stationCell(at));
          if (!previous || interior) vertexOwners.set(key, {index, interior});
        }
      }
      for (const [at, near] of [[coords[0], coords[1]], [coords.at(-1), coords.at(-2)]]) {
        const key = [type, Math.round(at[0]*10000), Math.round(at[1]*10000)].join("|");
        const dx = (near[0]-at[0])*Math.cos(at[1]*radians), dy = near[1]-at[1];
        const norm = Math.hypot(dx,dy) || 1;
        if (!junctions.has(key)) junctions.set(key, []);
        junctions.get(key).push({index, at, dx: dx/norm, dy: dy/norm, route: properties.ref || properties.line_number || properties.name});
      }
    }
  });
  for (const ends of junctions.values()) {
    if (ends.length === 2) {
      join(...ends);
    } else if (ends.length > 2) {
      hubCells?.add(stationCell(ends[0].at));
      // 岔口优先沿同一路号、转角最小的方向接续。
      const pairs = [];
      ends.forEach((a,i) => {
        for (const b of ends.slice(i+1)) {
          const alignment = -(a.dx*b.dx + a.dy*b.dy);
          if (alignment > .5) pairs.push({a,b, score: alignment + Number(!!a.route && a.route === b.route)});
        }
      });
      for (const {a,b} of pairs.sort((a,b) => b.score-a.score)) if (!a.joined && !b.joined) join(a,b);
    }
  }
  const ids = new Map(), distance = [];
  const corridor_index = parent.map((_, i) => {
    const group = root(i);
    if (!ids.has(group)) { ids.set(group, distance.length); distance.push(0); }
    const id = ids.get(group);
    distance[id] += lengths[i];
    return id;
  });
  return { corridor_index, corridor_len_hm: distance.map(km => Math.round(km*10)) };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const tables = JSON.parse(readFileSync(0, "utf8")).map(({path, key, family, stations}) => {
    const topology = JSON.parse(readFileSync(path));
    const hubs = new Set();
    const table = corridorTables(topojson.feature(topology, topology.objects[key]), family, stations ? hubs : undefined);
    const interchanges = [];
    if (stations) {
      JSON.parse(readFileSync(stations)).features.forEach(({geometry,properties}, index) => {
        if (properties.importance_rank >= 3 || properties.importance === "capital_core" || hubs.has(stationCell(geometry.coordinates))) {
          interchanges.push(index);
        }
      });
    }
    return {table, interchanges};
  });
  process.stdout.write(JSON.stringify(tables));
}
