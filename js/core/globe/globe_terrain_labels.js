import { monumentHeightKm } from "./globe_landmark_policy.js";
import { CITY_GROUND_SHADER, bindCityGround } from "./globe_city_model_ground.js";

const SIZE = 768;
const ROW = 64;
const COL = 384;
const RAD = Math.PI / 180;
const VERTEX = `#version 300 es
precision highp float;
precision highp sampler2D;
${CITY_GROUND_SHADER}
uniform sampler2D earthDepth;
uniform vec2 labelScale;
uniform vec3 radial;
uniform vec4 bounds;
uniform float lift;
uniform bool monument;
out vec2 uv;
void main() {
  vec3 site = radial;
  bool dry = !monument || structureMonument(site);
  vec3 ground = structureAnchor(site);
  vec4 anchor = structureClip(ground);
  vec3 ndc = anchor.xyz / max(.001, anchor.w);
  vec2 pixel = ndc.xy * .5 + .5;
  float depth = textureLod(earthDepth, pixel, 0.).r;
  float z = ndc.z * .5 + .5;
  // Allow the height interpolation error of a single mesh cell. Reject
  // anchors on the far side of the horizon and behind foreground ridges.
  bool blocked = !dry || z > depth + .00032 / max(.2, anchor.w)
    || anchor.w < .08 || dot(radial, structureEye - ground) < 0.;
  vec2 corner = vec2(float(gl_VertexID & 1), float(gl_VertexID >> 1));
  uv = (bounds.xy + vec2(corner.x, 1. - corner.y) * bounds.zw) / ${SIZE}.;
  vec2 shift = (corner - vec2(.5, 0.)) * bounds.zw;
  gl_Position = blocked ? vec4(2., 2., 2., 1.) :
    vec4(ndc.xy + (shift + vec2(0., lift)) * labelScale, 0., 1.);
}`;
const FRAGMENT = `#version 300 es
precision highp float;
uniform sampler2D labels;
in vec2 uv;
out vec4 color;
void main() { color = texture(labels, uv); }
`;

function direction([lon, lat]) {
  const r = Math.cos(lat * RAD);
  return [r * Math.sin(lon * RAD), Math.sin(lat * RAD), r * Math.cos(lon * RAD)];
}

export function layoutTerrainLabels(frame, candidates) {
  const { axes, eye, zoom, sx, sy, distance, cssWidth: width, cssHeight: height } = frame;
  const placed = [];
  const cap = Math.min(16, Math.max(3, Math.floor(width * height / 72000)));
  for (const item of candidates) {
    if (!item.name || zoom < Math.max(8, item.minZoom || 0)) continue;
    if (placed.length >= cap) break;
    const radial = direction(item.coordinates);
    const x = radial[0] - eye[0], y = radial[1] - eye[1], z = radial[2] - eye[2];
    const along = i => x * axes[i] + y * axes[i + 1] + z * axes[i + 2];
    const w = -along(6) / distance;
    if (w < .16 || w > 2.3 || (item.kind && zoom / w < (item.kind === "monument" ? 31 : 22))) continue;
    const cx = width * (.5 + .5 * along(0) / (sx * w));
    const lift = zoom < 22 ? 0 : item.kind === "monument"
      ? Math.max(24, height / (sy * w * 6371) * (monumentHeightKm(item) + .24)) : 16;
    const cy = height * (.5 - .5 * along(3) / (sy * w)) - lift / 2;
    const half = Math.min(92, 13 + [...item.name].reduce((v, c) => v + (c.charCodeAt(0) > 255 ? 6 : 3.6), 0));
    if (cx < half || cx > width - half || cy < 48 || cy > height - 8) continue;
    if (placed.some(p => Math.abs(p.cx - cx) < half + p.half + 9 && (Math.abs(p.cy - cy) < 35
      || (p.item.kind === "monument" && cy > p.cy && cy < p.cy + p.lift / 2 + 14 && Math.abs(p.cx - cx) < half + 9)))) continue;
    placed.push({ item, cx, cy, half, radial, lift });
  }
  return placed;
}

function paintLabel(ctx, entry, index) {
  const { item } = entry;
  const strong = item.capital || item.rank === "metropolis";
  const monument = item.kind === "monument";
  ctx.font = (strong ? "bold 27px" : "600 24px") + " system-ui, sans-serif";
  const width = Math.min(COL - 4, 2 * Math.ceil(ctx.measureText(item.name).width / 2) + 30);
  const x = index % 2 * COL, y = (index >> 1) * ROW;
  ctx.textBaseline = "middle";
  ctx.textAlign = "center";
  ctx.fillStyle = monument ? "rgba(13, 25, 35, .78)" : "rgba(9, 20, 33, .48)";
  ctx.beginPath();
  ctx.roundRect(x + 2, y + 4, width - 4, 40, 9);
  ctx.fill();
  ctx.lineWidth = 3;
  ctx.lineJoin = "round";
  ctx.strokeStyle = "rgba(0, 12, 26, .68)";
  ctx.strokeText(item.name, x + width / 2, y + 24, width - 22);
  ctx.fillStyle = monument ? "#f7d994" : strong ? "#fff1ce" : "#ecf4f7";
  ctx.fillText(item.name, x + width / 2, y + 24, width - 22);
  ctx.beginPath();
  ctx.arc(x + width / 2, y + 54, strong || monument ? 5 : 3.5, 0, Math.PI * 2);
  ctx.strokeStyle = "#172433";
  ctx.lineWidth = 3;
  ctx.stroke();
  ctx.fill();
  return [x, y, width, ROW];
}

export function createTerrainLabels(gl, compile) {
  const program = compile(gl, VERTEX, FRAGMENT);
  const texture = gl.createTexture();
  const canvas = new OffscreenCanvas(SIZE, SIZE);
  const context = canvas.getContext("2d");
  const loc = key => gl.getUniformLocation(program, key);
  const uniforms = ["earthDepth", "labelScale", "radial", "bounds", "labels", "lift", "monument"].map(loc);
  let previous = [], boxes;
  function draw(frame, candidates) {
    const placed = layoutTerrainLabels(frame, candidates);
    if (!placed.length) return;
    const update = placed.length !== previous.length || placed.some(({ item }, i) => item !== previous[i]);
    gl.useProgram(program);
    bindCityGround(gl, program, frame);
    gl.activeTexture(gl.TEXTURE0 + 17);
    gl.bindTexture(gl.TEXTURE_2D, texture);
    if (update) {
      context.clearRect(0, 0, SIZE, SIZE);
      boxes = placed.map((entry, i) => paintLabel(context, entry, i));
      previous = placed.map(({ item }) => item);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, true);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, gl.RGBA, gl.UNSIGNED_BYTE, canvas);
    }
    gl.activeTexture(gl.TEXTURE0);
    gl.uniform1i(uniforms[0], 15);
    gl.uniform1i(uniforms[4], 17);
    gl.uniform2f(uniforms[1], 1 / frame.cssWidth, 1 / frame.cssHeight);
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
    try {
      placed.forEach(({ item, radial, lift }, i) => {
        gl.uniform3fv(uniforms[2], radial);
        gl.uniform4fv(uniforms[3], boxes[i]);
        gl.uniform1f(uniforms[5], lift);
        gl.uniform1i(uniforms[6], item.kind === "monument");
        gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
      });
    } finally {
      gl.disable(gl.BLEND);
    }
  }
  return {
    draw, bytes: SIZE * SIZE * 4,
    dispose() {
      gl.deleteProgram(program);
      gl.deleteTexture(texture);
      canvas.width = canvas.height = 0;
    },
  };
}
