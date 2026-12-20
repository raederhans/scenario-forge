import { resolveDataUrl } from "../data_base_url.js";
import "../json_resource_decoder_shared.js";

// On the development server the same logical asset is plain JSON. Deployed
// files may also arrive already decompressed by the server or service worker.
export async function fetchOptionalJson(url, { label, d3Client, fetchAsset } = {}) {
  const decoder = globalThis.__scenarioForgeJsonResourceDecoderShared;
  const gzip = decoder.isExplicitGzipJsonUrl(url);
  if (!gzip && d3Client) return d3Client.json(resolveDataUrl(url));
  const response = await (fetchAsset ? fetchAsset(url) : fetch(resolveDataUrl(url)));
  if (!response?.ok) throw new Error(`${label} request failed: ${response?.status ?? "invalid response"}`);
  if (!gzip) return response.json();
  return (await decoder.decodeResponsePayload(response, { url, label })).payload;
}
