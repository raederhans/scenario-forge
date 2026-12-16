import "../political_chunk_binary_shared.js";

// Keep public URLs readable by older clients. An alternate delivery may only
// replace the matching PGT1 file in the same directory, never a different LOD.
export function preferredPoliticalDelivery(source) {
  const variant = source?.political_topology_v2;
  if (!variant || !globalThis.__scenarioForgePoliticalChunkBinaryShared?.supportsGrid) return null;
  const standalone = !!source.runtime_topology_url;
  const url = standalone ? source.runtime_topology_url : source.url;
  const digest = standalone ? source.runtime_topology_delivery_sha256 : source.sha256;
  if (!standalone && (source.layer !== "political" || source.lod !== "coarse" || source.global_coverage !== true
      || source.data_format !== "political-topology-v1" || !(variant.byte_size < source.byte_size))) return null;
  if (typeof url !== "string" || !url.endsWith(".pgeom.gz") || url.endsWith(".v2.pgeom.gz")
      || variant.data_format !== "political-topology-v2" || variant.encoding !== "gzip"
      || typeof variant.sha256 !== "string" || !/^[0-9a-f]{64}$/.test(variant.sha256)
      || variant.base_sha256 !== digest || !/^[0-9a-f]{64}$/.test(digest)
      || (source.geometry_set_id || "") !== (variant.geometry_set_id || "")
      || !Number.isSafeInteger(variant.byte_size) || variant.byte_size <= 0
      || !Number.isSafeInteger(variant.decoded_byte_size) || variant.decoded_byte_size <= 0
      || variant.url !== url.slice(0, -".pgeom.gz".length) + "." + variant.sha256.slice(0, 16) + ".v2.pgeom.gz") {
    return null;
  }
  return variant;
}
