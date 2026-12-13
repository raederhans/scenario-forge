import { getUnitCounterIconPathById, getUnitCounterPresetById } from "../unit_counter_presets.js";
import { divisionColor, forceSymbolSize } from "../divisions/markers.js";

// Map ink is self-contained. The print/export path serializes the SVG without
// the editor stylesheet. These same drawings also appear in the inspector.
const NS = "http://www.w3.org/2000/svg";
const ink = "#142426", dark = "#203234", paper = "#f4ecd7", brass = "#edc884";
const typeface = "'Segoe UI', Arial, sans-serif";
const rank = { corps: 3, army: 4, army_group: 5, theater: 6 };

function add(parent, tag, attrs, value) {
  const element = parent.ownerDocument.createElementNS(NS, tag);
  for (const [key, v] of Object.entries(attrs)) {
    if (v != null) element.setAttribute(key, v);
  }
  if (value != null) element.textContent = value;
  parent.appendChild(element);
  return element;
}
function path(parent, d, fill, stroke, width = 1, extra) {
  return add(parent, "path", { d, fill, stroke, "stroke-width": stroke && width, ...extra });
}
function box(parent, x, y, width, height, fill, stroke, name, rx = 1) {
  return add(parent, "rect", { x, y, width, height, rx, fill, stroke, class: name });
}
function print(parent, name, value, x, y, size, fill, maxWidth, weight = 700) {
  if (!value) return;
  const squeeze = maxWidth && String(value).length * size * .63 > maxWidth;
  return add(parent, "text", { class: name, x, y, "font-size": size, "font-weight": weight, fill,
    "textLength": squeeze ? maxWidth : null, lengthAdjust: squeeze ? "spacingAndGlyphs" : null }, value);
}

// Prefer the parent division in composite names such as "1 Lie/115 Bubing Shi".
// Other numbers need an ordinal, a formation name or an explicit number marker.
// In particular, never derive a number from a roster ID, a year or a # suffix.
const designationPatterns = [
  /^\d{1,3}\s+Lie\s*\/\s*(\d{1,3})\s+(?:\S+\s+){0,3}Shi\b/iu,
  /^(?:第\s*|No\.?\s*|(?:New|Independent)\s+)?(\d{1,3})(?:st|nd|rd|th|e|ère|ere|ème|eme|er|re|a|ya|ye|y|°|o|ú|ra|da|ta|ma|va|na|do|d)?(?=$|[.\s'’"·(\-]|[\u3400-\u9fff])/iu,
  /(?:^|\s)(?:Di|Xin)\s+(\d{1,3})\s+(?:Shi|Juntu[aá]n)\b/iu,
  /(?:^|\s)Dai[-\s](\d{1,3})\s+(?:'[^']{1,40}'\s+)?Shidan\b/iu,
  /(?:^|[\s(])N(?:[°o]|r)\.?\s*(\d{1,3})(?=$|[\s).])/iu,
  /(?:^|[\s-])(?:divisi[oó]n|divizi[ae]|(?:Gebirgs|Grenz)?brigade|regiment|juntu[aá]n)\s+(\d{1,3})(?=$|[\s).])/iu,
  /\bal-(\d{1,3})i$/iu,
  /^(\d{1,3})(?:thama|tiya|tuta|suuma|mye|z?yém)\.?\s/iu,
  /^(?:Infanterie de montagne|Pasukan Marinir|Brigade Komando Territorium)\s+(\d{1,3})$/iu,
  /^(?:Blindata|PGD\.)\s+(\d{1,3})\s+(?:Brigada|Operationsgruppe)\b/iu,
];

export function formationNumber(label) {
  const name = String(label || "").normalize("NFKC").trim();
  if (!name) return "";
  for (const pattern of designationPatterns) {
    const number = name.match(pattern);
    if (number) return number[1];
  }
  const chinese = name.match(/^第([〇零一二三四五六七八九十百]{1,5})(?![〇零一二三四五六七八九十百千万])/u)?.[1];
  if (!chinese) return "";
  const digits = chinese.replaceAll("〇", "零").replace(/[零一二三四五六七八九]/gu, c => "零一二三四五六七八九".indexOf(c));
  if (/^\d{1,3}$/.test(digits)) return digits;
  const compound = digits.match(/^(?:([1-9])百0?)?(?:([1-9]?)十)?([1-9]?)$/);
  if (!compound) return "";
  const tens = compound[2] === "" ? 1 : Number(compound[2] || 0);
  return String(Number(compound[1] || 0) * 100 + tens * 10 + Number(compound[3] || 0));
}

function mix(color, tint, amount) {
  const n = Number.parseInt(color.slice(1), 16), m = Number.parseInt(tint.slice(1), 16);
  const channel = shift => Math.round(((n >> shift) & 255) * (1 - amount) + ((m >> shift) & 255) * amount);
  return "rgb(" + [16, 8, 0].map(channel).join(",") + ")";
}

export function forceSymbolModel(row, state, labels = true) {
  const [width, height] = forceSymbolSize(row);
  const subject = row.hq || row.unit;
  const tags = row.nationTags || [subject.nationTag];
  const role = row.role || (row.stationCount > 1 ? "cluster" : row.units.length > 1 ? "stack" : "division");
  const count = row.hq ? row.count : row.units.length;
  const badge = tags.length > 1 ? "" : String(subject.nationTag || "").slice(0, 4);
  const preset = !row.hq && getUnitCounterPresetById(subject.presetId);
  return {
    role, width, height, compact: !!row.compact, count, sites: row.stationCount || 0,
    tag: labels ? badge : "", colors: tags.slice(0, 3).map(tag => divisionColor(state, tag)),
    nations: tags.length, pinned: !!row.units?.some(unit => unit.pinned),
    level: rank[subject.level] || 2, extra: row.hq ? row.overflow?.length || 0 : 0,
    icon: preset?.iconId, code: preset?.shortCode,
    number: formationNumber(subject.label) || (!subject.customLabel ? formationNumber(subject.labelZh) : ""),
  };
}

function echelon(g, count, cx, y, color, step = 6) {
  const x = cx - (count - 1) * step / 2;
  let marks = "";
  for (let i = 0; i < count; i++) {
    const l = x + i * step - 2;
    marks += "M" + l + " " + (y - 2) + "l4 4m-4 0l4-4";
  }
  path(g, marks, "none", color, 1.2, { class: "division-hq-rank", "stroke-linecap": "square" });
}

function colorBand(g, colors, x, y, w, h) {
  const step = h / colors.length;
  colors.forEach((color, i) => box(g, x, y + step * i, w, step, color, null, "division-color", 0));
}

function backs(g, w, h, count) {
  for (let i = count >= 3 ? 4 : 2; i; i -= 2) {
    box(g, -w + i, -h - i, w * 2, h * 2, i === 4 ? "#c0bba9" : paper, ink, "division-stack-back");
  }
}

function branch(g, icon, x, y, scale) {
  path(g, getUnitCounterIconPathById(icon), "none", ink, .66, {
    class: "division-type", transform: "translate(" + x + " " + y + ") scale(" + scale + ")",
    "stroke-linecap": "round", "stroke-linejoin": "round",
  });
}

function division(g, m) {
  const w = m.width / 2, h = m.height / 2, stack = m.role === "stack";
  const color = m.colors[0];
  if (stack) backs(g, w, h, m.count);
  box(g, -w + 1, -h + 1.6, m.width, m.height, "#07141566", null, "division-shadow");
  box(g, -w, -h, m.width, m.height, ink, ink, "division-face", 1.4);
  box(g, 1-w, 1-h, m.width-2, m.height-2, mix(color, paper, .88), null, "division-stock", .6);
  path(g, "M" + (1.5-w) + " " + (h-1.5) + "h" + (m.width-3) + "v" + (3-m.height), "none", "#15242555");
  if (m.compact) {
    colorBand(g, m.colors, -15, -9, 4, 18);
    branch(g, m.icon, stack ? -3.5 : 2, 0, stack ? 1.28 : 2.15);
    if (stack) {
      box(g, 4, -9, 11, 18, dark);
      print(g, "division-count", m.count, 9.5, 3.8, 11, paper, 10, 800);
    }
    return;
  }
  // Dark top binding with rank and country. The right-hand cartouche bears
  // either the unit's printed ordinal or the multiplicity of a physical stack.
  box(g, -22, -13, 44, 9, mix(color, ink, .68), null, null, .4);
  colorBand(g, m.colors, -22, -13, 5, 9);
  path(g, "M-16.5-12.5v8M-21.5-3.5h42", "none", "#fff8de9f", .75);
  echelon(g, 2, m.tag ? -8 : 1, -8.5, paper, 6.5);
  print(g, "division-tag", m.tag, 10, -5.55, 8.4, paper, 20);
  branch(g, m.icon, -10, 4.55, 2.05);
  if (stack) {
    box(g, 1.5, -2.5, 19.5, 14, dark, null, "division-multiplicity");
    print(g, "division-count", "×" + m.count, 11.25, 8.5, 11.7, "#fff4d7", 18, 800);
  } else {
    path(g, "M1-1.7v12.5", "none", "#283b3b61", .8);
    print(g, "division-ordinal", m.number || m.code, 11, m.number ? 9 : 7.7,
      m.number ? 13 : 8.7, ink, 18, 800);
  }
}

function cluster(g, m) {
  const w = m.width / 2, h = m.height / 2, b = m.compact ? -1 : 4;
  // Clipped shoulders and the linked-site sign distinguish geographic
  // aggregation from the offset paper edges of a single-site stack.
  const outline = "M" + (4-w) + " " + (-h) + "h" + (m.width-8) + "l4 4v" + (m.height-8)
    + "l-4 4h" + (8-m.width) + "l-4-4v" + (8-m.height) + "Z";
  path(g, outline, ink, ink, 1.5, { transform: "translate(1 1.4)", opacity: .38 });
  path(g, outline, mix(m.colors.length > 1 ? "#52696b" : m.colors[0], ink, .7), ink, 1.4, { class: "division-face" });
  path(g, outline, "none", "#ddd0aa", .75, { transform: "scale(.95 .91)" });
  colorBand(g, m.colors, 3-w, 4-h, 3.5, m.height-8);
  const left = (b + 6 - w) / 2;
  const showTag = !m.compact && (m.nations > 1 || m.tag);
  if (showTag) {
    if (m.nations > 1) {
      path(g, "M-15-2v-7l6 1.5-6 2", brass, brass, 1);
      print(g, "division-tag", m.nations, -4.5, -2, 8.5, paper, 9);
    } else print(g, "division-tag", m.tag, left, -2, 8.3, paper, 18);
  }
  const y = showTag ? 4.5 : 0;
  const nodeX = m.compact ? left : left - (m.sites > 9 ? 5.5 : 4.6);
  path(g, "M-3 2L0-2L3 2", "none", brass, 1.2, { transform: "translate(" + nodeX + " " + y + ")" });
  for (const [x, dy] of [[-3, 2], [0, -2], [3, 2]]) {
    add(g, "circle", { cx: nodeX+x, cy: y+dy, r: 1.3, fill: brass });
  }
  if (!m.compact) print(g, "division-sites", m.sites, left+4.5, y+3.2, 9.6, paper, 10.5);
  path(g, "M" + b + " " + (2-h) + "H" + (w-4.5) + "l2.5 2.5V" + (h-4.5) + "l-2.5 2.5H" + b + "Z", paper);
  print(g, "division-count", m.count, (w+b-2) / 2, 4.6, m.compact ? 12 : 14, ink, w-b-3, 800);
}

function command(g, m) {
  const flag = m.role === "placed-hq";
  const face = flag ? "M-25-14H27L21 0L27 14H-25Z" : "M-21-14H21L27 0L21 14H-21L-27 0Z";
  path(g, face, ink, ink, 1.6, { opacity: .45, transform: "translate(1 1.5)" });
  path(g, face, flag ? paper : dark, ink, 1.5, { class: "division-hq-face" });
  if (flag) {
    path(g, "M-24-13H25L21-3H-24Z", mix(m.colors[0], ink, .62));
    path(g, "M-25.5-15V15", "none", ink, 3.1);
    path(g, "M-26-15V15", "none", brass, 1.4);
    path(g, "M-26-18l2.3 3-2.3 2.6-2.3-2.6Z", brass, ink, .9);
    colorBand(g, m.colors, -23, -2, 4, 15);
    echelon(g, m.level, -1, -8, paper, 6.5);
    print(g, "division-hq-code", "HQ", m.tag ? -8 : 0, 9, 10.7, ink, 17, 800);
    print(g, "division-tag", m.tag, 10, 8.5, 8.3, ink, 18);
  } else {
    path(g, face, "none", brass, 1, { "stroke-dasharray": "3 2", transform: "scale(.94 .88)" });
    path(g, "M-18-1H-14V9H-18Z", m.colors[0], "#e1d7b4", .6);
    echelon(g, m.level, 0, -6.75, brass);
    print(g, "division-tag", m.tag, -4, 7.8, 8.6, paper, 17);
    print(g, "division-hq-count", m.count, m.tag ? 13 : 2, 9, 11.8, paper, 14, 800);
  }
  if (m.extra) {
    box(g, 12, -16, 17, 12, brass, ink, "division-hq-overflow", 1);
    print(g, "division-extra-count", "+" + m.extra, 20.5, -6.8, 9.5, ink, 15);
  }
}

// Geometry, labels and selection live outside this cached piece of artwork.
// Reuse the face (and therefore its hit target) while dragging or panning.
export function paintForceSymbol(group, model) {
  const key = JSON.stringify(model);
  if (group.__symbolKey === key) return;
  group.replaceChildren();
  group.setAttribute("font-family", typeface);
  group.setAttribute("text-anchor", "middle");
  group.setAttribute("font-variant-numeric", "tabular-nums");
  group.setAttribute("pointer-events", "none");
  if (model.role === "cluster") cluster(group, model);
  else if (model.role === "stack" || model.role === "division") division(group, model);
  else command(group, model);
  if (model.pinned) {
    path(group, "M-4-6H4L3-4V-1L5 1.5H.9L0 7L-.9 1.5H-5L-3-1V-4Z", "#ffce70", ink, 1.35, {
      class: "division-pin", "stroke-linejoin": "round",
      transform: "translate(" + model.width / 2 + " " + (1-model.height / 2) + ") rotate(24)",
    });
  }
  group.__symbolKey = key;
}

export function createFieldGlyph(iconId) {
  const svg = document.createElementNS(NS, "svg");
  svg.setAttribute("viewBox", "-5.25 -3.6 10.5 7.2");
  svg.setAttribute("aria-hidden", "true");
  path(svg, getUnitCounterIconPathById(iconId), "none", "currentColor", .68, {
    "stroke-linecap": "round", "stroke-linejoin": "round",
  });
  return svg;
}

const manualRanks = { bn: "II", reg: "III", bde: "×", div: "××", corps: "×××", army: "××××", wing: "WG", taskforce: "TF" };

// Only the independent, hand-authored overlay has equipment/organization
// fields. Keep those two gauges out of historical roster symbols entirely.
export function paintManualCounter(group, m, iconPath, baseFill) {
  const color = /^#[a-f0-9]{6}$/i.test(m.nation.color) ? m.nation.color : "#637575";
  const stock = m.baseFillColor || baseFill || paper;
  const tag = m.nation.tag?.slice(0, 4);
  const key = JSON.stringify([m.sizeToken, color, stock, tag, m.echelon, m.shortCode, m.strengthText,
    m.organizationPct, m.equipmentPct, m.renderer, m.sidc, !!m.symbolUri, iconPath]);
  if (group.__symbolKey === key) return;
  group.replaceChildren();
  group.setAttribute("font-family", typeface);
  group.setAttribute("text-anchor", "middle");
  group.setAttribute("transform", "scale(" + m.metrics.scale + ")");
  const n = Number.parseInt(stock.slice(1), 16);
  const luminance = ((n >> 16) * 299 + ((n >> 8) & 255) * 587 + (n & 255) * 114) / 1000;
  const mark = luminance < 127 ? paper : ink;
  box(group, -26, -14, 54, 32, "#08151766", null, "unit-counter-shadow");
  box(group, -27, -16, 54, 32, stock, ink, "unit-counter-shell", 1.4);
  box(group, -26.5, -15.5, 53, 11, mix(color, ink, .67), null, "unit-counter-binding");
  box(group, -26.5, -15.5, 5, 11, color, null, "unit-counter-strip", 0);
  print(group, "unit-counter-echelons", manualRanks[m.echelon] || m.echelonLabel?.slice(0, 3), tag ? -10 : 0, -6.6, 10.2, paper, 22);
  print(group, "unit-counter-tag-text", tag, 13, -6.5, 10, paper, 23);
  if (m.renderer === "milstd" && m.symbolUri) {
    add(group, "image", { class: "unit-counter-milsymbol", x: -25.5, y: -3.5, width: 24, height: 18,
      preserveAspectRatio: "xMidYMid meet", href: m.symbolUri });
  } else {
    path(group, iconPath, "none", mark, .68, { class: "unit-counter-icon", "stroke-linecap": "round",
      "stroke-linejoin": "round", transform: "translate(-13.5 5.5) scale(2.25)" });
  }
  const text = m.strengthText || m.shortCode;
  print(group, "unit-counter-type-text", text.length > 5 ? text.slice(0, 4) + "…" : text, 12.5, 5, 10.6, mark, 22, 800);
  for (const [i, [name, percent, fill]] of [["org", m.organizationPct, "#68c7a6"], ["equip", m.equipmentPct, brass]].entries()) {
    box(group, 1, 7 + i * 3.6, 23, 3.3, ink, null, "unit-counter-" + name + "-track", .3);
    box(group, 1.5, 7.5 + i * 3.6, 22 * percent / 100, 2.3, fill, null, "unit-counter-" + name + "-fill", .2);
  }
  group.__symbolKey = key;
}

// Selection is a set of sighting corners. The continuous jade rule underneath
// remains visible if a selected division belongs to the highlighted front.
function corners(m) {
  const x = m.markerWidth / 2 + 2, y = m.markerHeight / 2 + 2;
  return "M" + (7-x) + " " + -y + "h-7v6M" + (x-7) + " " + -y + "h7v6"
    + "M" + (7-x) + " " + y + "h-7v-6M" + (x-7) + " " + y + "h7v-6";
}

export function enterForceSymbols(enter, name) {
  const marker = enter.append("g").attr("class", name).attr("pointer-events", "none")
    .attr("text-anchor", "middle").attr("font-family", typeface).attr("font-weight", 700);
  marker.append("title");
  const focus = marker.append("g").attr("class", "division-highlight").attr("data-division-transient", "")
    .attr("fill", "none").attr("pointer-events", "none");
  focus.append("rect").attr("class", "division-assignment").attr("stroke", "#77dcc1")
    .attr("stroke-width", 1.8).attr("rx", 2);
  focus.append("path").attr("stroke", "#372b1c").attr("stroke-width", 4.4);
  focus.append("path").attr("stroke", "#ffe09b").attr("stroke-width", 2.4);
  marker.append("g").attr("class", "division-art");
  return marker;
}

export function updateForceSymbols(markers, state, editing) {
  const labels = state.annotationView?.showUnitLabels !== false;
  markers.select(".division-art").each(function (d) {
    paintForceSymbol(this, forceSymbolModel(d, state, labels));
    this.querySelector(".division-face, .division-hq-face").setAttribute("pointer-events", editing ? "all" : "none");
  });
  const focus = markers.select(".division-highlight").attr("display", d => d.selected || d.assigned ? null : "none");
  focus.select("rect").attr("display", d => d.assigned ? null : "none")
    .attr("x", d => -d.markerWidth / 2 - 1.7).attr("y", d => -d.markerHeight / 2 - 1.7)
    .attr("width", d => d.markerWidth + 3.4).attr("height", d => d.markerHeight + 3.4);
  focus.selectAll("path").data(d => [d, d]).attr("d", d => d.selected ? corners(d) : null);
}

export function symbolTransform(d, k) {
  return "translate(" + (d.projected[0] + (d.offsetX || 0) / k) + "," + (d.projected[1] + (d.offsetY || 0) / k)
    + ") scale(" + 1 / k + ")";
}

export function drawSymbolLeaders(group, data, k) {
  const displaced = data.filter(d => d.offsetX || d.offsetY);
  const leaders = group.selectAll("g.division-symbol-leader").data(displaced, d => d.key).join(enter => {
    const leader = enter.append("g").attr("class", "division-symbol-leader").attr("pointer-events", "none")
      .attr("fill", "none").attr("stroke-linejoin", "round");
    leader.append("path").attr("stroke", ink).attr("stroke-width", 3);
    leader.append("path").attr("stroke", paper).attr("stroke-width", 1.2);
    leader.append("circle").attr("fill", brass).attr("stroke", ink).attr("stroke-width", 1.2).attr("r", 2.6);
    return leader;
  }).attr("transform", d => symbolTransform(d, k)).lower();
  leaders.selectAll("path").data(d => [d, d]).attr("d", d => (d.role === "placed-hq" ? "M-26 12V16" : "M0 0") + "L" + -d.offsetX + " " + -d.offsetY);
  leaders.select("circle").attr("cx", d => -d.offsetX).attr("cy", d => -d.offsetY);
}
