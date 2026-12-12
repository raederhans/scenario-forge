// The classic startup worker and the main-thread fallback consume the same
// lossless TopoJSON representation produced by tools/political_chunk_binary.py.
(() => {
  function decodePoliticalTopology(buffer) {
    const bytes = new Uint8Array(buffer);
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const invalid = () => { throw new Error("Invalid PGT1 political topology."); };
    if (bytes.length < 24 || view.getUint32(0) !== 0x50475431) invalid();
    const nx = view.getUint32(4, true), ny = view.getUint32(8, true);
    const arcCount = view.getUint32(12, true), pointCount = view.getUint32(16, true);
    const end = view.getUint32(20, true);
    if (!nx || !ny || !arcCount || nx > pointCount || ny > pointCount
        || pointCount > 4_194_304 || arcCount * 2 > pointCount
        || end < 24 + nx + ny + arcCount + pointCount * 2 || end >= bytes.length) invalid();
    const topology = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes.subarray(end)));
    if (topology?.type !== "Topology" || "arcs" in topology || "transform" in topology
        || !Array.isArray(topology.objects?.political?.geometries)) invalid();
    let cursor = 24;
    function read() {
      let result = 0;
      for (let shift = 0; shift <= 28; shift += 7) {
        if (cursor >= end) invalid();
        const octet = bytes[cursor++];
        if (shift === 28 && octet > 15) invalid();
        result |= (octet & 127) << shift;
        if (octet < 128) return result >>> 0;
      }
      invalid();
    }
    const signed = value => (value >>> 1) ^ -(value & 1);
    function axis(length) {
      const values = new Float64Array(length);
      let microdegrees = 0;
      for (let i = 0; i < length; i++) {
        const token = read();
        if (token) {
          microdegrees += signed(token - 1);
          values[i] = microdegrees / 1_000_000;
        } else {
          if (cursor + 8 > end) invalid();
          values[i] = view.getFloat64(cursor, true);
          cursor += 8;
        }
        if (!(Math.abs(values[i]) <= 360) || (i && values[i] <= values[i - 1])) invalid();
      }
      return values;
    }
    const xs = axis(nx), ys = axis(ny);
    const arcs = new Array(arcCount);
    let x = 0, y = 0, remaining = pointCount;
    for (let i = 0; i < arcCount; i++) {
      const count = read();
      if (count < 2 || count > remaining || 2 * count > end - cursor) invalid();
      remaining -= count;
      const arc = new Array(count);
      for (let j = 0; j < count; j++) {
        x += signed(read());
        y += signed(read());
        if (x < 0 || x >= nx || y < 0 || y >= ny) invalid();
        arc[j] = [xs[x], ys[y]];
      }
      arcs[i] = arc;
    }
    if (cursor !== end || remaining !== 0) invalid();
    topology.arcs = arcs;
    return topology;
  }

  globalThis.__scenarioForgePoliticalChunkBinaryShared = Object.freeze({
    decoderFor: url => /\.pgeom\.gz$/i.test(String(url).split(/[?#]/, 1)[0]) ? decodePoliticalTopology : null,
  });
})();
