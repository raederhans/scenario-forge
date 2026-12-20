import { decodeBathymetryDepth, invertProjectedPoint, invertProjectedRow } from './bathymetry_texture_math.js';
import { depthToToneIndex } from './bathymetry_texture_palette.js';

const BAYER = [0, 8, 2, 10, 12, 4, 14, 6, 3, 11, 1, 9, 15, 7, 13, 5];
const CONTOURS = [200, 1000, 2000, 4000];

export function estimateGeographicBounds(width, height, inverseFn, gridSize = 33) {
  const samples = [], longitudes = [];
  let south = 90, north = -90, longitudeStep = 0, latitudeStep = 0, touchesEdge = false;
  for (let row = 0; row < gridSize; row++) for (let col = 0; col < gridSize; col++) {
    const point = inverseFn(col * width / (gridSize - 1), row * height / (gridSize - 1));
    samples.push(point);
    if (!point) continue;
    const [lon, lat] = point;
    longitudes.push(lon);
    south = Math.min(south, lat); north = Math.max(north, lat);
    if (row === 0 || col === 0 || row === gridSize - 1 || col === gridSize - 1) touchesEdge = true;
    for (const neighbor of [col > 0 ? samples[samples.length - 2] : null,
      row > 0 ? samples[samples.length - 1 - gridSize] : null]) {
      if (!neighbor) continue;
      const difference = Math.abs(lon - neighbor[0]);
      longitudeStep = Math.max(longitudeStep, Math.min(difference, 360 - difference));
      latitudeStep = Math.max(latitudeStep, Math.abs(lat - neighbor[1]));
    }
  }
  if (!longitudes.length) return null;
  longitudes.sort((a, b) => a - b);
  let west = longitudes[0], east = longitudes[longitudes.length - 1], largestGap = 180;
  for (let i = 1; i < longitudes.length; i++) {
    const gap = longitudes[i] - longitudes[i - 1];
    if (gap > largestGap) { largestGap = gap; west = longitudes[i]; east = longitudes[i - 1]; }
  }
  const span = east < west ? east - west + 360 : east - west;
  south = Math.max(-90, south - latitudeStep); north = Math.min(90, north + latitudeStep);
  if (!touchesEdge || span + 2 * longitudeStep >= 359) return [-180, south, 180, north];
  const normalize = (lon) => ((lon + 180) % 360 + 360) % 360 - 180;
  return [normalize(west - longitudeStep), south, normalize(east + longitudeStep), north];
}

const VERTEX_SHADER = `#version 300 es
void main() {
  vec2 p = vec2((gl_VertexID << 1) & 2, gl_VertexID & 2);
  gl_Position = vec4(p * 2.0 - 1.0, 0.0, 1.0);
}`;

const DEPTH_COMMON = `#version 300 es
precision highp float;
precision highp int;
precision highp sampler2DArray;
precision highp usampler2D;
uniform sampler2D overviewTex, overlayTex, rampTex;
uniform sampler2DArray tileTex;
uniform usampler2D indexTex;
uniform mat3 inverseTransform;
uniform vec4 projection;
uniform vec4 overlayBounds;
uniform vec2 blockOrigin, blockSize;
uniform float maxDepth, toneScale, contourStrength;
uniform float hillshadeStrength, hillshadeExaggeration;
uniform int detail, hasOverlay, preset;

const float PI = 3.141592653589793;
const float M = 0.8660254037844386;
const float A1 = 1.340264, A2 = -0.081106, A3 = 0.000893, A4 = 0.003796;
const float stops[9] = float[9](0.,50.,100.,200.,500.,1000.,2000.,4000.,6000.);
const float tones[9] = float[9](0.,.14,.25,.38,.50,.61,.73,.89,1.);
const float contours[4] = float[4](200.,1000.,2000.,4000.);
const int bayer[16] = int[16](0,8,2,10,12,4,14,6,3,11,1,9,15,7,13,5);

// Pixel center -> inverse affine transform -> Equal Earth inverse -> lon/lat.
bool geographic(vec2 pixel, out vec2 ll) {
  vec2 plane = (inverseTransform * vec3(pixel, 1.)).xy;
  vec2 raw = vec2(plane.x - projection.y, projection.z - plane.y) / projection.x;
  float l = raw.y;
  bool converged = false;
  for (int i = 0; i < 12; i++) {
    float l2 = l*l, l6 = l2*l2*l2;
    float delta = (l*(A1+A2*l2+l6*(A3+A4*l2))-raw.y)/(A1+3.*A2*l2+l6*(7.*A3+9.*A4*l2));
    l -= delta;
    if (abs(delta) < 1e-7) { converged = true; break; }
  }
  if (!converged || abs(l) > PI/3. + 1e-7) return false;
  float l2=l*l, l6=l2*l2*l2;
  float lambda=M*raw.x*(A1+3.*A2*l2+l6*(7.*A3+9.*A4*l2))/cos(l);
  if (abs(lambda) > PI) return false;
  ll = vec2(mod(lambda-projection.w+PI,2.*PI)-PI, asin(clamp(sin(l)/M,-1.,1.))) * (180./PI);
  return true;
}

float imageValue(sampler2D tex, vec2 uv, bool wrapX) {
  ivec2 size = textureSize(tex, 0);
  vec2 p = uv * vec2(size) - .5, f = fract(p);
  ivec2 base = ivec2(floor(p));
  float values[4];
  for (int i=0;i<4;i++) {
    ivec2 q=base+ivec2(i%2,i/2);
    q.x=wrapX ? (q.x%size.x+size.x)%size.x : clamp(q.x,0,size.x-1);
    q.y=clamp(q.y,0,size.y-1);
    values[i]=texelFetch(tex,q,0).r*255.;
  }
  return mix(mix(values[0],values[1],f.x),mix(values[2],values[3],f.x),f.y);
}

// Four global-grid texels cross tile boundaries before interpolation.
float encoded(vec2 ll) {
  vec2 uv=vec2((ll.x+180.)/360.,(90.-ll.y)/180.);
  float value=imageValue(overviewTex,uv,true);
  if (detail == 1) {
    int tileSize=textureSize(tileTex,0).x;
    ivec2 world=ivec2(18,9)*tileSize;
    vec2 p=uv*vec2(world)-.5, f=fract(p);
    ivec2 base=ivec2(floor(p));
    float values[4]; bool missing=false;
    for(int i=0;i<4;i++) {
      ivec2 q=base+ivec2(i%2,i/2);
      q.x=(q.x%world.x+world.x)%world.x; q.y=clamp(q.y,0,world.y-1);
      uint layer=texelFetch(indexTex,q/tileSize,0).r;
      if(layer==255u) missing=true;
      values[i]=(layer==0u || layer==255u) ? 0. : texelFetch(tileTex,ivec3(q%tileSize,int(layer)-1),0).r*255.;
    }
    if(!missing) value=mix(mix(values[0],values[1],f.x),mix(values[2],values[3],f.x),f.y);
  }
  if(hasOverlay==1) {
    float span=overlayBounds.z-overlayBounds.x;
    if(span<0.) span+=360.;
    float dx=mod(ll.x-overlayBounds.x+360.,360.);
    if(dx<=span && ll.y>=overlayBounds.y && ll.y<=overlayBounds.w) {
      float v=imageValue(overlayTex,vec2(dx/span,(overlayBounds.w-ll.y)/(overlayBounds.w-overlayBounds.y)),span==360.);
      if(v>.5) value=v;
    }
  }
  return value;
}
float depthAt(vec2 pixel) {
  vec2 ll;
  if(!geographic(pixel,ll)) return -1.;
  float v=encoded(ll);
  return maxDepth*pow(max(0.,v-1.)/254.,2.);
}`;

// A one-pixel halo keeps the four neighbours exact even at export block
// boundaries. Integer storage preserves every float bit without a float
// color-buffer extension. Negative depth denotes points outside the globe.
const DEPTH_FRAGMENT_SHADER = `${DEPTH_COMMON}
out uint depthBits;
void main() {
  vec2 pixel=blockOrigin+vec2(gl_FragCoord.x,blockSize.y-gl_FragCoord.y);
  depthBits=floatBitsToUint(depthAt(pixel));
}`;

// Specialize at link time. A uniform branch can still evaluate the inverse
// projection and four texture lookups for each neighbour on software WebGL.
const colorShader = readDepth => `${DEPTH_COMMON}
uniform usampler2D depthGrid;
out vec4 color;
float sampleDepth(vec2 pixel, ivec2 offset, float outside) {
  float d=${readDepth};
  return d<0. ? outside : d;
}
int toneIndex(float depth) {
  float d=clamp(depth,0.,6000.), t=0.;
  for(int i=1;i<9;i++) {
    if(d<=stops[i]) { t=mix(tones[i-1],tones[i],(d-stops[i-1])/(stops[i]-stops[i-1])); break; }
  }
  return int(floor(clamp(.5+(t-.5)*toneScale,0.,1.)*255.+.5));
}
void main() {
  vec2 pixel=blockOrigin+vec2(gl_FragCoord.x,blockSize.y-gl_FragCoord.y);
  float value=sampleDepth(pixel,ivec2(0),-1.);
  bool inside=value>=0.;
  float depth=inside ? value : 0.;
  float derivative=fwidth(depth);
  if(!inside) { color=vec4(0.); return; }
  vec3 rgb=texelFetch(rampTex,ivec2(toneIndex(depth),0),0).rgb;
  if(preset==1) {
    float dx=(sqrt(sampleDepth(pixel,ivec2(1,0),depth))-sqrt(sampleDepth(pixel,ivec2(-1,0),depth)))*.5;
    float dy=(sqrt(sampleDepth(pixel,ivec2(0,1),depth))-sqrt(sampleDepth(pixel,ivec2(0,-1),depth)))*.5;
    float light=dot(normalize(vec3(-dx*hillshadeExaggeration,-dy*hillshadeExaggeration,1.)),vec3(-.5,-.5,.7071067811865476));
    float brightness=1.+clamp(light-.7071067811865476,-hillshadeStrength,hillshadeStrength);
    ivec2 q=ivec2(floor(pixel));
    float dither=((float(bayer[(q.y%4)*4+q.x%4])+.5)/16.-.5)/255.;
    rgb=rgb*brightness+dither;
  } else if(preset==2) {
    for(int i=0;i<4;i++) {
      float coverage=max(0.,1.-abs(depth-contours[i])/max(derivative,1e-6));
      vec3 line=texelFetch(rampTex,ivec2(toneIndex(contours[i]),0),0).rgb*.65;
      rgb=mix(rgb,line,coverage*contourStrength);
    }
  }
  color=vec4(rgb,1.);
}`;

export const BATHYMETRY_FRAGMENT_SHADER = colorShader('depthAt(pixel+vec2(offset))');
// Texture rows run bottom-up, while the shading offsets run top-down.
const GRID_FRAGMENT_SHADER = colorShader(
  'uintBitsToFloat(texelFetch(depthGrid,ivec2(gl_FragCoord.xy)+1+ivec2(offset.x,-offset.y),0).r)');

export function createBathymetryTextureRenderer({ createCanvas, getWebGL2Context = (canvas) => canvas.getContext('webgl2', { premultipliedAlpha: false }) }) {
  let pixels = new WeakMap(), gpu = null, unavailable = false, outputCanvas = null;
  function read(image) {
    if (pixels.has(image)) return pixels.get(image);
    let rgba = image.data;
    if (rgba?.length === image.width * image.height) return image;
    if (!rgba) {
      const canvas = createCanvas(image.width, image.height);
      canvas.width = image.width; canvas.height = image.height;
      const ctx = canvas.getContext('2d');
      ctx.drawImage(image, 0, 0);
      rgba = ctx.getImageData(0, 0, image.width, image.height).data;
    }
    const data = new Uint8Array(image.width * image.height);
    for (let i = 0; i < data.length; i++) data[i] = rgba[4 * i];
    const result = { width: image.width, height: image.height, data };
    pixels.set(image, result);
    return result;
  }
  // A full overview readback would allocate two extra 4320×2160 RGBA
  // buffers. Bound the scratch canvas and readback to 1 MiB each and make
  // the conversion interruptible. Only cache complete single-channel data.
  function* primeCpuImages({ source, overlay }) {
    for (const image of [source.getOverview(), overlay?.bitmap || overlay]) {
      if (!image || pixels.has(image)) continue;
      const { width, height } = image;
      const count = width * height;
      if (image.data?.length === count || count <= 262144) continue;
      const stripeHeight = Math.max(1, Math.floor(262144 / width));
      const ctx = image.data ? null : createCanvas(width, stripeHeight).getContext('2d', { willReadFrequently: true });
      const data = new Uint8Array(count);
      for (let y = 0; y < height; y += stripeHeight) {
        const rows = Math.min(height - y, stripeHeight);
        const start = y * width, end = start + rows * width;
        if (ctx) {
          ctx.globalCompositeOperation = 'copy';
          ctx.drawImage(image, 0, y, width, rows, 0, 0, width, rows);
        }
        const rgba = ctx ? ctx.getImageData(0, 0, width, rows).data : image.data;
        for (let i = start, j = ctx ? 0 : start * 4; i < end; i++, j += 4) data[i] = rgba[j];
        yield;
      }
      pixels.set(image, { width, height, data });
    }
  }
  const wrap = (n, size) => ((n % size) + size) % size;
  // Raster indices are integers. Interior samples need no modular arithmetic.
  const wrapIndex = (n, size) => n >= 0 && n < size ? n : wrap(n, size);
  function bilinear(image, u, v, wrapX) {
    const x = u * image.width - 0.5, y = v * image.height - 0.5;
    const ix = Math.floor(x), iy = Math.floor(y), fx = x - ix, fy = y - iy;
    const x0 = wrapX ? wrapIndex(ix, image.width) : Math.max(0, Math.min(image.width - 1, ix));
    const x1 = wrapX ? wrapIndex(ix + 1, image.width) : Math.max(0, Math.min(image.width - 1, ix + 1));
    const y0 = Math.max(0, Math.min(image.height - 1, iy)) * image.width;
    const y1 = Math.max(0, Math.min(image.height - 1, iy + 1)) * image.width;
    const data = image.data;
    return (data[y0 + x0] * (1 - fx) + data[y0 + x1] * fx) * (1 - fy)
      + (data[y1 + x0] * (1 - fx) + data[y1 + x1] * fx) * fy;
  }
  function createDetailSampler(tiles, present, tileSize, missing) {
    const worldWidth = 18 * tileSize, worldHeight = 9 * tileSize;
    // Resolve each tile once, on first use. null is dry land and undefined
    // means we requested detail but must use the overview until it arrives.
    const grid = new Array(18 * 9);
    function tileAt(col, row) {
      const index = row * 18 + col;
      if (index in grid) return grid[index];
      const key = `${col}_${row}`, bitmap = tiles.get(key);
      if (bitmap) grid[index] = read(bitmap).data;
      else if (present.has(key)) {
        missing.add(key);
        grid[index] = undefined;
      } else grid[index] = null;
      return grid[index];
    }
    function sample(x, y) {
      const xx = wrapIndex(x, worldWidth), yy = Math.max(0, Math.min(worldHeight - 1, y));
      const data = tileAt(Math.floor(xx / tileSize), Math.floor(yy / tileSize));
      return data ? data[(yy % tileSize) * tileSize + xx % tileSize] : data === null ? 0 : -1;
    }
    return function tileSamples(lon, lat) {
      const x = (lon + 180) / 360 * worldWidth - .5, y = (90 - lat) / 180 * worldHeight - .5;
      const ix = Math.floor(x), iy = Math.floor(y), fx = x - ix, fy = y - iy;
      const col = Math.floor(ix / tileSize), row = Math.floor(iy / tileSize);
      const tx = ix - col * tileSize, ty = iy - row * tileSize;
      if (tx < tileSize - 1 && ty < tileSize - 1) {
        const data = tileAt(col, row);
        if (!data) return data === null ? 0 : null;
        const offset = ty * tileSize + tx;
        return (data[offset] * (1 - fx) + data[offset + 1] * fx) * (1 - fy)
          + (data[offset + tileSize] * (1 - fx) + data[offset + tileSize + 1] * fx) * fy;
      }
      // At a seam, collect all missing keys even if the first sample is absent.
      const a = sample(ix, iy), b = sample(ix + 1, iy);
      const c = sample(ix, iy + 1), d = sample(ix + 1, iy + 1);
      if (a < 0 || b < 0 || c < 0 || d < 0) return null;
      return (a * (1 - fx) + b * fx) * (1 - fy) + (c * (1 - fx) + d * fx) * fy;
    };
  }

  function release() {
    if (!gpu) return;
    const { gl, program, depthProgram, textures } = gpu;
    if (gpu.grid) {
      gl.deleteTexture(gpu.grid.texture);
      gl.deleteFramebuffer(gpu.grid.framebuffer);
    }
    if (depthProgram) gl.deleteProgram(depthProgram);
    if (gpu.gridProgram) gl.deleteProgram(gpu.gridProgram);
    for (const texture of textures) gl.deleteTexture(texture);
    gl.deleteProgram(program);
    gpu = null;
  }
  function initialize(prewarm = false) {
    const canvas = createCanvas(1, 1);
    const gl = getWebGL2Context(canvas);
    if (!gl) return null;
    const pending = prewarm ? gl.getExtension('KHR_parallel_shader_compile') : null;
    function link(fragment) {
      const program = gl.createProgram();
      for (const [type, code] of [[gl.VERTEX_SHADER, VERTEX_SHADER], [gl.FRAGMENT_SHADER, fragment]]) {
        const shader = gl.createShader(type);
        gl.shaderSource(shader, code); gl.compileShader(shader);
        if (!pending && !gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
          const message = gl.getShaderInfoLog(shader);
          gl.deleteShader(shader); gl.deleteProgram(program); throw new Error(message);
        }
        gl.attachShader(program, shader); gl.deleteShader(shader);
      }
      gl.linkProgram(program);
      if (!pending && !gl.getProgramParameter(program, gl.LINK_STATUS)) {
        const message = gl.getProgramInfoLog(program); gl.deleteProgram(program); throw new Error(message);
      }
      return program;
    }
    const program = link(BATHYMETRY_FRAGMENT_SHADER);
    let depthProgram = null, gridProgram = null;
    try {
      depthProgram = link(DEPTH_FRAGMENT_SHADER);
      gridProgram = link(GRID_FRAGMENT_SHADER);
    } catch {
      if (depthProgram) gl.deleteProgram(depthProgram);
      depthProgram = null;
    }
    // getParameter forces a round trip that waits for every queued GPU command;
    // read these constants once instead of stalling each frame behind raster work.
    const limits = {
      maxTexture: gl.getParameter(gl.MAX_TEXTURE_SIZE),
      maxLayers: gl.getParameter(gl.MAX_ARRAY_TEXTURE_LAYERS),
      viewport: gl.getParameter(gl.MAX_VIEWPORT_DIMS),
    };
    const state = { gl, canvas, program, depthProgram, gridProgram, pending, limits, textures: Array.from({ length: 5 }, () => gl.createTexture()),
      source: null, overview: null, overlay: undefined, ramp: null, capacity: 0,
      layers: new Map(), tileImages: new Map(), index: null };
    canvas.addEventListener?.('webglcontextlost', (event) => {
      event.preventDefault();
      if (gpu === state) { gpu = null; unavailable = false; }
    });
    return state;
  }
  function prewarm() {
    if (gpu || unavailable) return;
    try { gpu = initialize(true); unavailable = !gpu; } catch { unavailable = true; }
  }
  // wait=true blocks on LINK_STATUS so an export never completes without the
  // depth texture; frames keep polling COMPLETION_STATUS_KHR instead.
  function isReady({ wait = false } = {}) {
    if (gpu?.pending) {
      const { gl, pending } = gpu;
      try {
        for (const program of [gpu.program, gpu.depthProgram, gpu.gridProgram]) {
          if (!program) continue;
          if (!wait && !gl.getProgramParameter(program, pending.COMPLETION_STATUS_KHR)) return false;
          if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
            if (program === gpu.program) throw new Error(gl.getProgramInfoLog(program));
            gl.deleteProgram(gpu.depthProgram);
            gl.deleteProgram(gpu.gridProgram);
            gpu.depthProgram = gpu.gridProgram = null;
            break;
          }
        }
        gpu.pending = null;
      } catch { release(); unavailable = true; }
    }
    return !!gpu || unavailable;
  }
  // At most 16 MiB of scratch storage. Keep the direct shader path if the
  // driver cannot allocate the temporary surface.
  function prepareGrid(width, height) {
    if (!gpu.depthProgram || gpu.grid === null) return null;
    if (gpu.grid?.width === width && gpu.grid.height === height) return gpu.grid;
    const { gl } = gpu;
    if (gpu.grid) {
      // A failed resize must not leave a complete but undersized attachment.
      gl.deleteTexture(gpu.grid.texture);
      gl.deleteFramebuffer(gpu.grid.framebuffer);
    }
    const grid = { texture: gl.createTexture(), framebuffer: gl.createFramebuffer(), width, height };
    if (grid.texture && grid.framebuffer) {
      gl.activeTexture(gl.TEXTURE0 + 5);
      gl.bindTexture(gl.TEXTURE_2D, grid.texture);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
      gl.texStorage2D(gl.TEXTURE_2D, 1, gl.R32UI, width, height);
      gl.bindFramebuffer(gl.FRAMEBUFFER, grid.framebuffer);
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, grid.texture, 0);
      const complete = gl.checkFramebufferStatus(gl.FRAMEBUFFER) === gl.FRAMEBUFFER_COMPLETE;
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
      if (complete) {
        gpu.grid = grid;
        return grid;
      }
    }
    gl.deleteTexture(grid.texture);
    gl.deleteFramebuffer(grid.framebuffer);
    gpu.grid = null;
    return null;
  }

  function drawGpu(options, inverse, tiles, tileSize, overlayImage, output) {
    const { gl, canvas, textures } = gpu;
    const { width, height, source, projectionParams: p, ramp, overlay, detail, preset, contourStrength,
      hillshadeStrength, hillshadeExaggeration } = options;
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
    gl.pixelStorei(gl.UNPACK_COLORSPACE_CONVERSION_WEBGL, gl.NONE);
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
    function bind(unit, target) { gl.activeTexture(gl.TEXTURE0 + unit); gl.bindTexture(target, textures[unit]); }
    function parameters(target) {
      gl.texParameteri(target, gl.TEXTURE_MIN_FILTER, gl.NEAREST); gl.texParameteri(target, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
      gl.texParameteri(target, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE); gl.texParameteri(target, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    }
    function uploadImage(image) {
      if (image.data) gl.texImage2D(gl.TEXTURE_2D, 0, gl.R8, image.width, image.height, 0, gl.RED, gl.UNSIGNED_BYTE, read(image).data);
      else gl.texImage2D(gl.TEXTURE_2D, 0, gl.R8, gl.RED, gl.UNSIGNED_BYTE, image);
    }
    const maxTexture = gpu.limits.maxTexture;
    if (gpu.overview !== source.getOverview()) {
      let image = source.getOverview();
      if (image.width > maxTexture) image = read(image);
      while (image.width > maxTexture) {
        const w = Math.ceil(image.width / 2), h = Math.ceil(image.height / 2);
        image = { width: w, height: h, data: Uint8Array.from({ length: w * h }, (_, i) =>
          Math.round(bilinear(image, (i % w + .5) / w, (Math.floor(i / w) + .5) / h, true))) };
      }
      bind(0, gl.TEXTURE_2D); parameters(gl.TEXTURE_2D);
      uploadImage(image);
      gpu.overview = source.getOverview();
    }
    const capacity = Math.min(254, gpu.limits.maxLayers, source.getCapacity());
    bind(1, gl.TEXTURE_2D_ARRAY); parameters(gl.TEXTURE_2D_ARRAY);
    if (gpu.capacity !== capacity || gpu.tileSize !== tileSize) {
      gl.texImage3D(gl.TEXTURE_2D_ARRAY, 0, gl.R8, tileSize, tileSize, capacity, 0, gl.RED, gl.UNSIGNED_BYTE, null);
      gpu.capacity = capacity; gpu.tileSize = tileSize;
      gpu.layers.clear(); gpu.tileImages.clear();
    }
    if (gpu.source !== source) { gpu.layers.clear(); gpu.tileImages.clear(); gpu.source = source; }
    for (const key of gpu.layers.keys()) {
      if (!tiles.has(key)) { gpu.layers.delete(key); gpu.tileImages.delete(key); }
    }
    const used = new Set(gpu.layers.values());
    for (const [key, bitmap] of tiles) {
      if (!gpu.layers.has(key)) {
        let layer = 0;
        while (used.has(layer)) layer++;
        gpu.layers.set(key, layer); used.add(layer);
      }
      if (gpu.tileImages.get(key) !== bitmap) {
        gl.texSubImage3D(gl.TEXTURE_2D_ARRAY, 0, 0, 0, gpu.layers.get(key), tileSize, tileSize, 1,
          gl.RED, gl.UNSIGNED_BYTE, bitmap.data ? read(bitmap).data : bitmap);
        gpu.tileImages.set(key, bitmap);
      }
    }
    const index = new Uint8Array(18 * 9);
    for (const key of source.getManifest().tiles.present) {
      const [col, row] = key.split('_').map(Number); index[row * 18 + col] = 255;
    }
    for (const [key, layer] of gpu.layers) {
      const [col, row] = key.split('_').map(Number); index[row * 18 + col] = layer + 1;
    }
    if (!gpu.index || index.some((value, i) => value !== gpu.index[i])) {
      bind(2, gl.TEXTURE_2D); parameters(gl.TEXTURE_2D);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.R8UI, 18, 9, 0, gl.RED_INTEGER, gl.UNSIGNED_BYTE, index);
      gpu.index = index;
    }
    if (gpu.overlay !== overlayImage) {
      const image = overlayImage || { width: 1, height: 1, data: new Uint8Array(1) };
      bind(3, gl.TEXTURE_2D); parameters(gl.TEXTURE_2D);
      uploadImage(image);
      gpu.overlay = overlayImage;
    }
    if (gpu.ramp !== ramp) {
      bind(4, gl.TEXTURE_2D); parameters(gl.TEXTURE_2D);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, 256, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, ramp);
      gpu.ramp = ramp;
    }
    const uniform = (pass, name) => gl.getUniformLocation(pass, name);
    function configure(pass) {
      gl.useProgram(pass);
      ['overviewTex', 'tileTex', 'indexTex', 'overlayTex', 'rampTex'].forEach((name, i) => {
        bind(i, i === 1 ? gl.TEXTURE_2D_ARRAY : gl.TEXTURE_2D); gl.uniform1i(uniform(pass, name), i);
      });
      gl.uniformMatrix3fv(uniform(pass, 'inverseTransform'), false, new Float32Array([inverse.a, inverse.b, 0, inverse.c, inverse.d, 0, inverse.e, inverse.f, 1]));
      gl.uniform4f(uniform(pass, 'projection'), p.scale, p.offsetX, p.offsetY, p.rotation);
      gl.uniform4fv(uniform(pass, 'overlayBounds'), overlay?.bounds || [-180, -90, 180, 90]);
      gl.uniform1f(uniform(pass, 'maxDepth'), source.getManifest().encoding.max_depth_m);
      gl.uniform1f(uniform(pass, 'toneScale'), Math.max(.6, Math.min(2.4, Number(ramp.scale) || 1)));
      gl.uniform1f(uniform(pass, 'contourStrength'), contourStrength);
      gl.uniform1f(uniform(pass, 'hillshadeStrength'), hillshadeStrength);
      gl.uniform1f(uniform(pass, 'hillshadeExaggeration'), hillshadeExaggeration);
      gl.uniform1i(uniform(pass, 'detail'), detail ? 1 : 0); gl.uniform1i(uniform(pass, 'hasOverlay'), overlay ? 1 : 0);
      gl.uniform1i(uniform(pass, 'preset'), preset === 'bathymetry_soft' ? 1 : preset === 'bathymetry_contours' ? 2 : 0);
    }
    function drawBlock(pass, x, y, w, h) {
      gl.useProgram(pass);
      gl.viewport(0, 0, w, h);
      gl.uniform2f(uniform(pass, 'blockOrigin'), x, y);
      gl.uniform2f(uniform(pass, 'blockSize'), w, h);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
    }
    const viewport = gpu.limits.viewport;
    const soft = preset === 'bathymetry_soft';
    const limit = soft ? 2048 : 4096;
    const limitX = Math.min(limit, maxTexture, viewport[0]) - (soft ? 2 : 0);
    const limitY = Math.min(limit, maxTexture, viewport[1]) - (soft ? 2 : 0);
    const grid = soft && prepareGrid(Math.min(width, limitX) + 2, Math.min(height, limitY) + 2);
    const program = grid ? gpu.gridProgram : gpu.program;
    if (grid) configure(gpu.depthProgram);
    configure(program);
    if (grid) gl.uniform1i(uniform(program, 'depthGrid'), 5);
    const ctx = output.getContext('2d');
    ctx.clearRect(0, 0, width, height);
    for (let y = 0; y < height; y += limitY) for (let x = 0; x < width; x += limitX) {
      const w = Math.min(limitX, width - x), h = Math.min(limitY, height - y);
      if (canvas.width !== w) canvas.width = w;
      if (canvas.height !== h) canvas.height = h;
      if (grid) {
        gl.bindFramebuffer(gl.FRAMEBUFFER, grid.framebuffer);
        drawBlock(gpu.depthProgram, x - 1, y - 1, w + 2, h + 2);
        gl.bindFramebuffer(gl.FRAMEBUFFER, null);
      }
      drawBlock(program, x, y, w, h);
      ctx.drawImage(canvas, x, y);
    }
  }

  function sizeOutput(width, height) {
    const canvas = outputCanvas ||= createCanvas(width, height);
    if (canvas.width !== width) canvas.width = width;
    if (canvas.height !== height) canvas.height = height;
    return canvas;
  }

  function render({ width, height, transform, projectionParams, source, ramp, preset,
    contourStrength = 0, overlay = null, detail = true, hillshadeStrength = .12, hillshadeExaggeration = 4,
    waitForGpu = false, transient = false }, deferred = false) {
    if (!gpu && !unavailable) {
      try { gpu = initialize(); unavailable = !gpu; } catch { unavailable = true; }
    }
    if (!isReady({ wait: waitForGpu })) return { canvas: null, backend: 'pending', coveredBounds: null, missingTileKeys: [] };
    const determinant = transform.a * transform.d - transform.b * transform.c;
    const inverse = { a: transform.d / determinant, b: -transform.b / determinant,
      c: -transform.c / determinant, d: transform.a / determinant,
      e: (transform.c * transform.f - transform.d * transform.e) / determinant,
      f: (transform.b * transform.e - transform.a * transform.f) / determinant };
    const geographic = (x, y) => invertProjectedPoint(projectionParams,
      inverse.a * x + inverse.c * y + inverse.e, inverse.b * x + inverse.d * y + inverse.f);
    const manifest = source.getManifest();
    const layerLimit = gpu ? Math.min(254, gpu.limits.maxLayers, source.getCapacity()) : Infinity;
    const tiles = new Map([...source.getLoadedTiles()].slice(-layerLimit));
    const tileSize = tiles.values().next().value?.width ?? manifest.tiles.tile_size ?? 600;
    const coveredBounds = estimateGeographicBounds(width, height, geographic);
    const overlayBitmap = overlay ? overlay.bitmap || overlay : null;
    if (gpu) {
      const canvas = transient ? createCanvas(width, height) : sizeOutput(width, height);
      const missingTileKeys = detail && coveredBounds
        ? source.getTileKeysForBounds(coveredBounds).filter((key) => !tiles.has(key)) : [];
      drawGpu({ width, height, source, projectionParams, ramp, overlay, detail, preset, contourStrength,
        hillshadeStrength, hillshadeExaggeration }, inverse, tiles, tileSize, overlayBitmap, canvas);
      return { canvas, backend: 'webgl2', coveredBounds, missingTileKeys, transient };
    }
    const overview = read(source.getOverview());
    const overlayImage = overlayBitmap ? read(overlayBitmap) : null;
    const missing = new Set();
    const tileSamples = detail ? createDetailSampler(tiles, new Set(manifest.tiles.present), tileSize, missing) : null;
    function sampleDepth(lon, lat) {
      let value = detail ? tileSamples(lon, lat) : null;
      if (value === null) value = bilinear(overview, (lon + 180) / 360, (90 - lat) / 180, true);
      if (overlay) {
        const [west, south, east, north] = overlay.bounds;
        const span = east < west ? east - west + 360 : east - west;
        const dx = wrap(lon - west, 360);
        if (dx <= span && lat >= south && lat <= north) {
          const v = bilinear(overlayImage, dx / span, (north - lat) / (north - south), span === 360);
          if (v > .5) value = v;
        }
      }
      return decodeBathymetryDepth(value, manifest.encoding);
    }
    // Evaluate the shading stencil lazily in its original order. This avoids
    // requesting unused corner tiles and keeps tile loading priority stable.
    const UNSAMPLED = -2, OUTSIDE = -1;
    function resetRow(row, y) {
      row.y = y + .5;
      row.projection = inverse.b === 0 ? invertProjectedRow(projectionParams, inverse.d * row.y + inverse.f) : null;
      row.depths.fill(UNSAMPLED);
      return row;
    }
    function newRow(y) {
      return resetRow({ depths: new Float64Array(width + 2) }, y);
    }
    function depthAt(row, x, otherwise = OUTSIDE) {
      let depth = row.depths[x + 1];
      if (depth === UNSAMPLED) {
        if (inverse.b === 0) {
          const lon = row.projection?.longitudeAt(inverse.a * (x + .5) + inverse.c * row.y + inverse.e);
          depth = lon == null ? OUTSIDE : sampleDepth(lon, row.projection.latitude);
        } else {
          const ll = geographic(x + .5, row.y);
          depth = ll ? sampleDepth(ll[0], ll[1]) : OUTSIDE;
        }
        row.depths[x + 1] = depth;
      }
      return depth === OUTSIDE ? otherwise : depth;
    }
    // Keep the last visible output intact until all rows are ready, even
    // when a resize changes the dimensions of the next surface.
    const canvas = transient ? createCanvas(width, height) : (outputCanvas ||= createCanvas(width, height));
    const image = canvas.getContext('2d').createImageData(width, height);
    const shaded = preset === 'bathymetry_soft' || preset === 'bathymetry_contours';
    const lineOffsets = CONTOURS.map((depth) => depthToToneIndex(depth, ramp.scale) * 4);
    const soft = preset === 'bathymetry_soft';
    const rgba = image.data;
    let above = shaded && newRow(-1), current = newRow(0), below = shaded && newRow(1);
    function paintRow(y) {
      if (y > 0) {
        if (shaded) {
          const recycled = above;
          above = current;
          current = below;
          below = resetRow(recycled, y + 1);
        } else resetRow(current, y);
      }
      if (inverse.b === 0 && !current.projection) return;
      for (let x = 0; x < width; x++) {
        const depth = depthAt(current, x);
        if (depth === OUTSIDE) continue;
        const tone = depthToToneIndex(depth, ramp.scale) * 4;
        let red = ramp[tone], green = ramp[tone + 1], blue = ramp[tone + 2];
        if (shaded) {
          const left = depthAt(current, x - 1, depth), right = depthAt(current, x + 1, depth);
          const top = depthAt(above, x, depth), bottom = depthAt(below, x, depth);
          if (soft) {
            const dx = (Math.sqrt(right) - Math.sqrt(left)) * .5 * hillshadeExaggeration;
            const dy = (Math.sqrt(bottom) - Math.sqrt(top)) * .5 * hillshadeExaggeration;
            // A flat gradient has unit length and exactly neutral lighting.
            const light = dx === 0 && dy === 0 ? Math.SQRT1_2
              : (.5 * dx + .5 * dy + Math.SQRT1_2) / Math.hypot(dx, dy, 1);
            const brightness = 1 + Math.max(-hillshadeStrength, Math.min(hillshadeStrength, light - Math.SQRT1_2));
            const dither = (BAYER[(y % 4) * 4 + x % 4] + .5) / 16 - .5;
            red = red * brightness + dither;
            green = green * brightness + dither;
            blue = blue * brightness + dither;
          } else {
            const derivative = Math.max(1e-6, (Math.abs(right - left) + Math.abs(bottom - top)) * .5);
            for (let i = 0; i < CONTOURS.length; i++) {
              const alpha = Math.max(0, 1 - Math.abs(depth - CONTOURS[i]) / derivative) * contourStrength;
              if (alpha === 0) continue;
              const offset = lineOffsets[i];
              red += (ramp[offset] * .65 - red) * alpha;
              green += (ramp[offset + 1] * .65 - green) * alpha;
              blue += (ramp[offset + 2] * .65 - blue) * alpha;
            }
          }
        }
        const offset = (y * width + x) * 4;
        rgba[offset] = Math.round(red);
        rgba[offset + 1] = Math.round(green);
        rgba[offset + 2] = Math.round(blue);
        rgba[offset + 3] = 255;
      }
    }
    let nextRow = 0;
    function advance(deadline = Infinity) {
      while (nextRow < height) {
        if (deadline !== Infinity && performance.now() >= deadline) return false;
        paintRow(nextRow++);
      }
      return true;
    }
    function publish() {
      if (nextRow < height) throw new Error('Bathymetry surface is not ready');
      if (!transient) sizeOutput(width, height);
      canvas.getContext('2d').putImageData(image, 0, 0);
      return { canvas, backend: 'cpu', coveredBounds, missingTileKeys: [...missing], transient };
    }
    if (deferred) return { advance, publish };
    advance();
    return publish();
  }
  function beginCpuSurface(options) {
    if (!unavailable) return null;
    const images = primeCpuImages(options);
    let job = null;
    return {
      advance(deadline) {
        while (!job) {
          if (performance.now() >= deadline) return false;
          if (images.next().done) job = render(options, true);
        }
        return job.advance(deadline);
      },
      publish: () => job.publish(),
    };
  }
  return { prewarm, isReady, render, isCpu: () => unavailable, beginCpuSurface,
    dispose() { release(); pixels = new WeakMap(); unavailable = false; outputCanvas = null; } };
}
