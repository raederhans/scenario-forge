const STANDARD = { width: 4096, url: new URL("../../../vendor/textures/globe/elevation-4096.webp", import.meta.url) };
const COMPACT = { width: 2048, url: new URL("../../../vendor/textures/globe/elevation-2048.webp", import.meta.url) };
const ELEVATION_UNIT = 14;

// Use the published raster as a file-relative anchor. The bundle relocates
// import.meta.url references and normalizes away directory trailing slashes.
export function elevationTileUrl(filename) {
  return new URL("detail/" + filename, STANDARD.url);
}

// The red channel stores metres above mean sea level, scaled from 0 to 9000.
export function createGlobeElevation(gl, program, onChange, forceCompact = false) {
  const controller = new AbortController();
  const { signal } = controller;
  const maxSize = gl.getParameter(gl.MAX_TEXTURE_SIZE);
  const compact = forceCompact || maxSize < STANDARD.width || globalThis.navigator?.deviceMemory <= 4;
  let texture = null;
  let bytes = 0;
  let failed = false;
  const stopped = () => signal.aborted || gl.isContextLost();

  function upload(bitmap) {
    const active = gl.getParameter(gl.ACTIVE_TEXTURE);
    const previous = gl.getParameter(gl.CURRENT_PROGRAM);
    const next = gl.createTexture();
    if (!next) return;
    try {
      gl.activeTexture(gl.TEXTURE0 + ELEVATION_UNIT);
      gl.bindTexture(gl.TEXTURE_2D, next);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.REPEAT);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.R8, gl.RED, gl.UNSIGNED_BYTE, bitmap);
      gl.generateMipmap(gl.TEXTURE_2D);
      if (gl.getError() !== gl.NO_ERROR) return;
      gl.useProgram(program);
      gl.uniform1i(gl.getUniformLocation(program, "elevationMap"), ELEVATION_UNIT);
      texture = next;
      bytes = Math.ceil(bitmap.width * bitmap.height * 4 / 3);
    } finally {
      if (texture !== next) gl.deleteTexture(next);
      gl.activeTexture(active);
      gl.useProgram(previous);
    }
  }

  async function load() {
    if (maxSize < COMPACT.width) return;
    for (const { width, url } of compact ? [COMPACT] : [STANDARD, COMPACT]) {
      if (stopped()) return;
      let bitmap;
      try {
        const response = await fetch(url, { signal });
        if (!response.ok || stopped()) continue;
        const blob = await response.blob();
        if (stopped()) return;
        bitmap = await createImageBitmap(blob, {
          colorSpaceConversion: "none", premultiplyAlpha: "none",
        });
        if (stopped()) return;
        if (bitmap.width === width && bitmap.height === width / 2) upload(bitmap);
      } catch {
        // Try the compact map after an unavailable, malformed or failed upload.
      } finally {
        bitmap?.close();
      }
      if (texture) return;
    }
  }

  load().then(() => {
    if (stopped()) return;
    failed = !texture;
    onChange();
  });
  return {
    get bytes() { return bytes; },
    get ready() { return !!texture; },
    get failed() { return failed; },
    dispose() {
      controller.abort();
      if (texture) gl.deleteTexture(texture);
      texture = null;
      bytes = 0;
    },
  };
}
