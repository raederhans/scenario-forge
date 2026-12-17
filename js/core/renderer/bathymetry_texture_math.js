const A1 = 1.340264, A2 = -0.081106, A3 = 0.000893, A4 = 0.003796;
const M = Math.sqrt(3) / 2;
const RAD = Math.PI / 180;
const TAU = Math.PI * 2;

export function decodeBathymetryDepth(v, encoding) {
  return v <= 1 ? 0 : encoding.max_depth_m * ((v - 1) / 254) ** 2;
}

export function encodeBathymetryDepth(depth, encoding) {
  return Math.round(1 + 254 * Math.sqrt(Math.max(0, Math.min(1, depth / encoding.max_depth_m))));
}

export function equalEarthRaw(lambda, phi) {
  const l = Math.asin(M * Math.sin(phi)), l2 = l * l, l6 = l2 * l2 * l2;
  return [lambda * Math.cos(l) / (M * (A1 + 3 * A2 * l2 + l6 * (7 * A3 + 9 * A4 * l2))),
    l * (A1 + A2 * l2 + l6 * (A3 + A4 * l2))];
}

function inverseRow(y) {
  let l = y, converged = false;
  for (let i = 0; i < 12; i++) {
    const l2 = l * l, l6 = l2 * l2 * l2;
    const delta = (l * (A1 + A2 * l2 + l6 * (A3 + A4 * l2)) - y)
      / (A1 + 3 * A2 * l2 + l6 * (7 * A3 + 9 * A4 * l2));
    l -= delta;
    if (Math.abs(delta) < 1e-12) { converged = true; break; }
  }
  if (!converged || Math.abs(l) > Math.PI / 3 + 1e-12) return null;
  const l2 = l * l, l6 = l2 * l2 * l2;
  return { factor: A1 + 3 * A2 * l2 + l6 * (7 * A3 + 9 * A4 * l2), cosine: Math.cos(l),
    phi: Math.asin(Math.max(-1, Math.min(1, Math.sin(l) / M))) };
}

function inverseLambda(row, x) {
  const lambda = M * x * row.factor / row.cosine;
  if (!Number.isFinite(lambda) || Math.abs(lambda) > Math.PI + 1e-12) return null;
  return lambda;
}

export function equalEarthRawInvert(x, y) {
  const row = inverseRow(y);
  if (!row) return null;
  const lambda = inverseLambda(row, x);
  return lambda === null ? null : [lambda, row.phi];
}

export function createProjectionInverseParams(projection) {
  const rotation = projection.rotate();
  if (rotation[1] || rotation[2] || projection.angle?.() || projection.reflectX?.() || projection.reflectY?.()
    || projection.clipAngle?.() || projection.clipExtent?.()) return null;
  const scale = projection.scale(), translate = projection.translate(), center = projection.center();
  const origin = equalEarthRaw(center[0] * RAD, center[1] * RAD);
  const params = { scale, offsetX: translate[0] - scale * origin[0],
    offsetY: translate[1] + scale * origin[1], rotation: rotation[0] * RAD };
  // d3 projections expose no raw-projection identity; compare their observable mapping.
  for (const [lon, lat] of [[0, 0], [41, 23], [-73, -51], [120, 70]]) {
    let lambda = lon * RAD + params.rotation;
    if (Math.abs(lambda) > Math.PI) lambda -= Math.round(lambda / (2 * Math.PI)) * 2 * Math.PI;
    const raw = equalEarthRaw(lambda, lat * RAD), actual = projection([lon, lat]);
    if (Math.abs(actual[0] - (params.offsetX + scale * raw[0])) > 1e-7
      || Math.abs(actual[1] - (params.offsetY - scale * raw[1])) > 1e-7) return null;
  }
  return params;
}

function longitudeAt(params, row, x) {
  const lambda = inverseLambda(row, (x - params.offsetX) / params.scale);
  if (lambda === null) return null;
  const shifted = lambda - params.rotation + Math.PI;
  // Most points already lie within a turn. Keep the same rounding as the
  // wrapped expression, including at the antimeridian.
  const positive = (Math.abs(shifted) < TAU ? shifted : shifted % TAU) + TAU;
  const wrapped = positive < TAU ? positive : positive < 2 * TAU ? positive - TAU : 0;
  return (wrapped - Math.PI) / RAD;
}

// On a horizontal scanline the iterative Equal Earth inverse only depends on y.
export function invertProjectedRow(params, y) {
  const row = inverseRow((params.offsetY - y) / params.scale);
  return row && { latitude: row.phi / RAD, longitudeAt: (x) => longitudeAt(params, row, x) };
}

export function invertProjectedPoint(params, x, y) {
  const row = inverseRow((params.offsetY - y) / params.scale);
  if (!row) return null;
  const lon = longitudeAt(params, row, x);
  return lon === null ? null : [lon, row.phi / RAD];
}
