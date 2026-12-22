import { BANDS, LUT_SIZE, autoCorrect, buildLut, curveTable, defaultParams, hueSwatch, labStats, lutToCube, parseCube } from "./grade.js";
import { CATEGORIES, PALETTES, PRESETS } from "./presets.js";
import { Renderer } from "./renderer.js";
import { FrameInterpolator } from "./interpolate.js";
import { TEXT_COLORS, TEXT_STYLES, drawTextLayers, loadTextFonts, registerUserFont, styleById } from "./text.js";

const $ = (id) => document.getElementById(id);

const IS_IOS = /iPad|iPhone|iPod/.test(navigator.userAgent) || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
const IS_TOUCH = matchMedia("(pointer: coarse)").matches;
// iOS Safari refuses canvases larger than 16.7 MP; desktop browsers allow far more.
const MAX_CANVAS_PIXELS = IS_IOS ? 16_777_216 : 120_000_000;

/** dblclick for mice, plus a double-tap detector, since iOS doesn't fire dblclick reliably. */
function onDoubleTap(el, fn) {
  el.addEventListener("dblclick", fn);
  let last = 0;
  el.addEventListener("pointerup", (e) => {
    if (e.pointerType !== "touch") return;
    const now = performance.now();
    if (now - last < 320) { last = 0; fn(e); } else last = now;
  });
}
const canvas = $("canvas");
const video = $("video");

let renderer;
try {
  renderer = new Renderer(canvas);
} catch (err) {
  $("drop").querySelector(".drop-sub").textContent = err.message;
}
// Phones can drop the GPU context under memory pressure; rebuild instead of
// leaving a black screen.
canvas.addEventListener("webglcontextlost", (e) => e.preventDefault());
canvas.addEventListener("webglcontextrestored", () => {
  renderer = new Renderer(canvas);
  lutParams = null;
  if (state.source?.kind === "image") renderer.setSource(state.source.bitmap, state.source.width, state.source.height);
  else if (state.source?.kind === "video") uploadVideoPreview();
  requestDraw();
});

const state = {
  params: defaultParams(),
  presetId: null,
  auto: { exposure: 0, temperature: 0, tint: 0 },
  autoOn: false,
  source: null, // { kind: "image" | "video", bitmap?, name, width, height }
  lut: null,
  split: false,
  holdOriginal: false, // press-and-hold on the photo
  viewMode: "edited", // "edited" | "original" | "split"
  band: BANDS[0].id,
  category: "Pro Looks",
  peek: null, // params of a look being hovered in the filmstrip
  refStats: null,
  exporting: null,
  texts: [], // { style, text, x, y, scale, font } title cards and subtitles
  textSel: -1,
};

// ---------------------------------------------------------------- sliders

const SLIDERS = {
  intensityRow: [["intensity", "Strength", 0, 100, 1]],
  lightRows: [
    ["exposure", "Exposure", -2, 2, 0.01],
    ["contrast", "Contrast", -100, 100, 1],
    ["highlights", "Highlights", -100, 100, 1],
    ["shadows", "Shadows", -100, 100, 1],
    ["whites", "Whites", -100, 100, 1],
    ["blacks", "Blacks", -100, 100, 1],
    ["fade", "Fade", 0, 100, 1],
  ],
  presenceRows: [
    ["clarity", "Clarity", -100, 100, 1],
    ["dehaze", "Dehaze", -100, 100, 1],
  ],
  calRows: [
    ["calRedHue", "Red hue", -100, 100, 1],
    ["calRedSat", "Red sat", -100, 100, 1],
    ["calGreenHue", "Green hue", -100, 100, 1],
    ["calGreenSat", "Green sat", -100, 100, 1],
    ["calBlueHue", "Blue hue", -100, 100, 1],
    ["calBlueSat", "Blue sat", -100, 100, 1],
  ],
  colorRows: [
    ["temperature", "Temperature", -100, 100, 1],
    ["tint", "Tint", -100, 100, 1],
    ["vibrance", "Vibrance", -100, 100, 1],
    ["saturation", "Saturation", -100, 100, 1],
    ["density", "Film density", 0, 100, 1],
    ["skinProtect", "Protect skin", 0, 100, 1],
  ],
  matchRows: [["matchAmt", "Strength", 0, 100, 1]],
  paletteRows: [["paletteAmt", "Amount", 0, 100, 1]],
  finishRows: [
    ["glow", "Glow", 0, 100, 1],
    ["rays", "Light rays", 0, 100, 1],
    ["halation", "Halation", 0, 100, 1],
    ["vignette", "Vignette", 0, 100, 1],
    ["grain", "Film grain", 0, 100, 1],
  ],
};
const WHEELS = [["shadow", "Shadows"], ["mid", "Midtones"], ["high", "Highlights"]];

const rows = new Map(); // key -> { input, output, get, set }

/** Slider fill: grows from zero, or from the centre for two-way controls. */
function paintFill(input) {
  const min = +input.min, max = +input.max, v = +input.value;
  const pct = (x) => `${((x - min) / (max - min)) * 100}%`;
  const zero = min < 0 && max > 0 ? 0 : min;
  input.style.setProperty("--lo", pct(Math.min(v, zero)));
  input.style.setProperty("--hi", pct(Math.max(v, zero)));
}

function makeRow(container, key, label, min, max, step, get, set) {
  const row = document.createElement("div");
  row.className = "row";
  const id = `s-${key}`;
  row.innerHTML = `<label for="${id}" title="Double-click to reset">${label}</label>
    <input type="range" id="${id}" min="${min}" max="${max}" step="${step}" />
    <output for="${id}"></output>`;
  const input = row.querySelector("input");
  const output = row.querySelector("output");
  const fmt = (v) => (step < 1 ? (+v).toFixed(2) : String(Math.round(v)));
  const sync = () => { input.value = get(); output.textContent = fmt(get()); paintFill(input); };
  input.addEventListener("input", () => {
    set(+input.value);
    output.textContent = fmt(input.value);
    paintFill(input);
    markCustom();
    onParamsChanged();
  });
  const reset = () => {
    set(get.default ?? 0);
    sync();
    onParamsChanged();
  };
  onDoubleTap(row.querySelector("label"), reset);
  input.addEventListener("dblclick", reset);
  container.append(row);
  rows.set(key, { sync, input });
  return { input, row };
}

const defaults = defaultParams();
for (const [containerId, list] of Object.entries(SLIDERS)) {
  const container = $(containerId);
  for (const [key, label, min, max, step] of list) {
    const get = () => state.params[key];
    get.default = defaults[key];
    makeRow(container, key, label, min, max, step, get, (v) => (state.params[key] = v));
  }
}

for (const [prefix, label] of WHEELS) {
  const container = $("wheelRows");
  const head = document.createElement("div");
  head.className = "sub";
  head.innerHTML = `<span class="swatch"></span>${label}`;
  container.append(head);
  const swatch = head.querySelector(".swatch");
  const hueKey = `${prefix}Hue`, amtKey = `${prefix}Amt`;
  const hueGet = () => state.params[hueKey];
  hueGet.default = defaults[hueKey];
  const { input: hueInput } = makeRow(container, hueKey, "Hue", 0, 359, 1, hueGet, (v) => (state.params[hueKey] = v));
  const amtGet = () => state.params[amtKey];
  makeRow(container, amtKey, "Amount", 0, 100, 1, amtGet, (v) => (state.params[amtKey] = v));
  const stops = Array.from({ length: 13 }, (_, i) => hueSwatch(i * 30)).join(",");
  hueInput.style.setProperty("--track", `linear-gradient(90deg, ${stops})`);
  const paint = () => (swatch.style.background = hueSwatch(state.params[hueKey]));
  hueInput.addEventListener("input", paint);
  rows.set(`${prefix}-swatch`, { sync: paint });
}

// colour mixer: one set of sliders bound to the selected band
const bandButtons = new Map();
for (const band of BANDS) {
  const b = document.createElement("button");
  b.className = "band";
  b.title = band.label;
  b.setAttribute("aria-label", band.label);
  b.style.background = hueSwatch(band.center, 0.68, 0.15);
  b.addEventListener("click", () => { state.band = band.id; syncAll(); });
  $("bands").append(b);
  bandButtons.set(band.id, b);
}
for (const [key, label] of [["hue", "Hue"], ["sat", "Saturation"], ["lum", "Luminance"]]) {
  makeRow($("mixerRows"), `mixer-${key}`, label, -100, 100, 1,
    () => state.params.mixer[state.band][key],
    (v) => (state.params.mixer[state.band][key] = v));
}
rows.set("bands", {
  sync() {
    for (const [id, btn] of bandButtons) {
      const m = state.params.mixer[id];
      btn.classList.toggle("active", id === state.band);
      btn.classList.toggle("edited", !!(m.hue || m.sat || m.lum));
    }
  },
});

function syncAll() {
  for (const r of rows.values()) r.sync();
  drawCurve();
  document.querySelectorAll(".preset").forEach((el) => el.classList.toggle("active", el.dataset.id === (state.presetId ?? "")));
  $("auto").classList.toggle("active", state.autoOn);
  $("lookName").textContent = PRESETS.find((p) => p.id === state.presetId)?.name ?? (state.presetId === "custom" ? "Custom" : "Original");
  const key = state.params.palette.join(",");
  document.querySelectorAll(".palette").forEach((el) =>
    el.classList.toggle("active", el.dataset.hues === key && (state.params.paletteAmt > 0 || !key)));
  $("letterbox").value = String(state.params.letterbox);
}

// ---------------------------------------------------------------- tone curve

const CURVE_CHANNELS = [["rgb", "RGB", "#e6e6e6"], ["r", "R", "#ff6b6b"], ["g", "G", "#5fd38d"], ["b", "B", "#6ba8ff"]];
let curveCh = "rgb";
let dragIndex = -1;
const curveCanvas = $("curve");

for (const [id, label] of CURVE_CHANNELS) {
  const b = document.createElement("button");
  b.className = "curve-tab";
  b.textContent = label;
  b.setAttribute("role", "tab");
  b.addEventListener("click", () => { curveCh = id; drawCurve(); });
  $("curveTabs").append(b);
}

function drawCurve() {
  const ctx = curveCanvas.getContext("2d");
  const { width: W, height: H } = curveCanvas;
  ctx.clearRect(0, 0, W, H);
  ctx.strokeStyle = "#2a2a2a";
  ctx.lineWidth = 1;
  for (let i = 1; i < 4; i++) {
    ctx.beginPath(); ctx.moveTo((W * i) / 4, 0); ctx.lineTo((W * i) / 4, H); ctx.stroke();
    ctx.beginPath(); ctx.moveTo(0, (H * i) / 4); ctx.lineTo(W, (H * i) / 4); ctx.stroke();
  }
  ctx.strokeStyle = "#3a3a3a";
  ctx.beginPath(); ctx.moveTo(0, H); ctx.lineTo(W, 0); ctx.stroke();
  // other channels faintly, the active one bold
  for (const [id, , color] of CURVE_CHANNELS) {
    const pts = state.params.curves[id];
    const active = id === curveCh;
    if (!active && pts.length === 2 && pts[0][1] === 0 && pts[1][1] === 1) continue;
    const t = curveTable(pts);
    ctx.strokeStyle = color;
    ctx.globalAlpha = active ? 1 : 0.35;
    ctx.lineWidth = active ? 3 : 2;
    ctx.beginPath();
    for (let x = 0; x <= W; x += 2) {
      const y = t[Math.round((x / W) * 1023)];
      if (x === 0) ctx.moveTo(x, H - y * H); else ctx.lineTo(x, H - y * H);
    }
    ctx.stroke();
    if (active) {
      ctx.fillStyle = color;
      for (const [px, py] of pts) { ctx.beginPath(); ctx.arc(px * W, H - py * H, 9, 0, 7); ctx.fill(); }
    }
  }
  ctx.globalAlpha = 1;
  document.querySelectorAll(".curve-tab").forEach((el, i) => el.setAttribute("aria-selected", CURVE_CHANNELS[i][0] === curveCh));
}

function curvePos(e) {
  const r = curveCanvas.getBoundingClientRect();
  return [Math.min(1, Math.max(0, (e.clientX - r.left) / r.width)), Math.min(1, Math.max(0, 1 - (e.clientY - r.top) / r.height))];
}
function nearestPoint(pts, [x, y]) {
  let best = -1, bd = 0.045;
  pts.forEach(([px, py], i) => { const d = Math.hypot(px - x, py - y); if (d < bd) { bd = d; best = i; } });
  return best;
}
curveCanvas.addEventListener("pointerdown", (e) => {
  const pts = state.params.curves[curveCh];
  const pos = curvePos(e);
  dragIndex = nearestPoint(pts, pos);
  if (dragIndex < 0) {
    pts.push(pos);
    pts.sort((a, b) => a[0] - b[0]);
    dragIndex = pts.findIndex((q) => q === pos);
  }
  curveCanvas.setPointerCapture(e.pointerId);
  markCustom();
  drawCurve();
  onParamsChanged();
});
curveCanvas.addEventListener("pointermove", (e) => {
  if (dragIndex < 0 || !e.buttons) return;
  const pts = state.params.curves[curveCh];
  let [x, y] = curvePos(e);
  // end points stay at the edges; inner points stay between their neighbours
  if (dragIndex === 0) x = 0;
  else if (dragIndex === pts.length - 1) x = 1;
  else x = Math.min(pts[dragIndex + 1][0] - 0.01, Math.max(pts[dragIndex - 1][0] + 0.01, x));
  pts[dragIndex] = [x, y];
  drawCurve();
  onParamsChanged();
});
curveCanvas.addEventListener("pointerup", () => (dragIndex = -1));
onDoubleTap(curveCanvas, (e) => {
  const pts = state.params.curves[curveCh];
  const i = nearestPoint(pts, curvePos(e));
  if (i > 0 && i < pts.length - 1) {
    pts.splice(i, 1);
    drawCurve();
    onParamsChanged();
  }
});
$("curveReset").addEventListener("click", () => {
  state.params.curves[curveCh] = [[0, 0], [1, 1]];
  drawCurve();
  onParamsChanged();
});

function markCustom() {
  if (state.presetId && state.presetId !== "custom") {
    state.presetId = "custom";
    $("lookName").textContent = "Custom";
  }
}

// ---------------------------------------------------------------- presets

function paramsForPreset(preset) {
  const p = defaultParams();
  if (preset) {
    const { mixer, palette, curves, ...rest } = preset.p;
    Object.assign(p, rest);
    for (const [id, m] of Object.entries(mixer ?? {})) p.mixer[id] = { ...m };
    for (const [ch, pts] of Object.entries(curves ?? {})) p.curves[ch] = pts.map((q) => [...q]);
    if (palette) p.palette = [...palette];
    if (preset.lut) p.extLut = lutFull.get(preset.lut) ?? lutThumb.get(preset.lut) ?? null;
  }
  // A reference look, framing and strength are the user's choices, not the look's.
  for (const k of ["match", "matchAmt", "letterbox", "intensity"]) p[k] = state.params[k];
  if (state.autoOn) {
    p.exposure += state.auto.exposure;
    p.temperature += state.auto.temperature;
    p.tint += state.auto.tint;
  }
  return p;
}

function applyPreset(preset) {
  state.params = paramsForPreset(preset);
  state.presetId = preset?.id ?? null;
  state.peek = null;
  $("peek").hidden = true;
  $("removeLut").hidden = !preset?.userLut;
  syncAll();
  onParamsChanged();
  // Film LUTs apply instantly from their preview copy, then switch to the
  // full-precision table as soon as it has downloaded.
  if (preset?.lut && !lutFull.has(preset.lut)) {
    ensureFullLut(preset.lut).then(() => {
      if (state.presetId !== preset.id) return;
      state.params.extLut = lutFull.get(preset.lut);
      onParamsChanged();
    }).catch(() => { /* keep the preview copy */ });
  }
}

// ---------------------------------------------------------------- film LUT library

const lutFull = new Map(); // id -> { size: 33, data } full precision
const lutThumb = new Map(); // id -> { size: 17, data } shipped in pack.json
const lutLoading = new Map();
let lutSources = {};
const LUT_COLLECTION = { glassmeter: (e) => (e.bw ? "B&W Film" : "Film Emulation"), derby: () => "Film Lab", slay: () => "Film Lab" };

function decodeThumb(b64) {
  const bin = atob(b64);
  const data = new Float32Array(bin.length);
  for (let i = 0; i < bin.length; i++) data[i] = bin.charCodeAt(i) / 255;
  return { size: 17, data };
}

function ensureFullLut(id) {
  if (!lutLoading.has(id)) {
    lutLoading.set(id, fetch(`luts/${id}.bin`).then((r) => {
      if (!r.ok) throw new Error(`LUT ${id} unavailable`);
      return r.arrayBuffer();
    }).then((buf) => {
      const u = new Uint16Array(buf);
      const data = new Float32Array(u.length);
      for (let i = 0; i < u.length; i++) data[i] = u[i] / 65535;
      lutFull.set(id, { size: 33, data });
    }));
  }
  return lutLoading.get(id);
}

fetch("luts/pack.json").then((r) => r.json()).then((pack) => {
  lutSources = pack.sources;
  for (const e of pack.luts) {
    lutThumb.set(e.id, decodeThumb(e.thumb));
    const preset = {
      id: `lut-${e.id}`, cat: LUT_COLLECTION[e.source](e), name: e.name,
      note: pack.sources[e.source].credit, lut: e.id, p: { skinProtect: 0 },
    };
    PRESETS.push(preset);
    addCategory(preset.cat);
    addPresetButton(preset);
  }
  showCategory(state.category);
  renderThumbnails();
}).catch((err) => console.warn("Film LUT library unavailable:", err));

// ---------------------------------------------------------------- your own LUTs (.cube import)

const DB = "bevgradz", STORE = "luts", FONT_STORE = "fonts";
function openDb() {
  return new Promise((res, rej) => {
    // v2 adds imported fonts next to imported LUTs
    const req = indexedDB.open(DB, 2);
    req.onupgradeneeded = () => {
      const db = req.result;
      for (const name of [STORE, FONT_STORE]) if (!db.objectStoreNames.contains(name)) db.createObjectStore(name, { keyPath: "id" });
    };
    req.onsuccess = () => res(req.result);
    req.onerror = () => rej(req.error);
  });
}
async function dbAll(store = STORE) {
  const db = await openDb();
  return new Promise((res, rej) => {
    const q = db.transaction(store).objectStore(store).getAll();
    q.onsuccess = () => res(q.result);
    q.onerror = () => rej(q.error);
  });
}
async function dbPut(rec, store = STORE) {
  const db = await openDb();
  return new Promise((res, rej) => {
    const tx = db.transaction(store, "readwrite");
    tx.objectStore(store).put(rec);
    tx.oncomplete = res;
    tx.onerror = () => rej(tx.error);
  });
}
async function dbDelete(id, store = STORE) {
  const db = await openDb();
  return new Promise((res) => {
    const tx = db.transaction(store, "readwrite");
    tx.objectStore(store).delete(id);
    tx.oncomplete = res;
    tx.onerror = res;
  });
}

function addUserLut(rec) {
  const lut = { size: rec.size, data: new Float32Array(rec.data) };
  lutFull.set(rec.id, lut);
  lutThumb.set(rec.id, lut);
  const preset = { id: `lut-${rec.id}`, cat: "My LUTs", name: rec.name, note: "Your LUT", lut: rec.id, userLut: true, p: { skinProtect: 0 } };
  PRESETS.push(preset);
  addPresetButton(preset);
  return preset;
}

$("lutFile").addEventListener("change", async (e) => {
  const files = [...e.target.files];
  e.target.value = "";
  let last = null;
  for (const file of files) {
    try {
      const { size, data } = parseCube(await file.text());
      const rec = { id: `user-${Date.now()}-${Math.round(Math.random() * 1e6)}`, name: file.name.replace(/\.cube$/i, ""), size, data: data.buffer };
      try { await dbPut(rec); } catch { /* private browsing: keep it for this session only */ }
      last = addUserLut(rec);
    } catch (err) {
      alert(`${file.name}: ${err.message}`);
    }
  }
  if (last) {
    showCategory("My LUTs");
    renderThumbnails();
    applyPreset(last);
  }
});

$("removeLut").addEventListener("click", async () => {
  const preset = PRESETS.find((x) => x.id === state.presetId);
  if (!preset?.userLut) return;
  await dbDelete(preset.lut).catch(() => {});
  PRESETS.splice(PRESETS.indexOf(preset), 1);
  document.querySelector(`.preset[data-id="${CSS.escape(preset.id)}"]`)?.remove();
  for (const [k] of thumbs) if (k === preset) thumbs.delete(k);
  applyPreset(null);
});

dbAll().then((recs) => {
  recs.forEach(addUserLut);
  showCategory(state.category);
  if (recs.length) renderThumbnails();
}).catch(() => { /* IndexedDB unavailable */ });

const thumbCanvas = document.createElement("canvas");
let thumbRenderer;
const thumbs = new Map();
function addPresetButton(preset) {
  const btn = document.createElement("button");
  btn.className = "preset";
  btn.dataset.id = preset?.id ?? "";
  btn.dataset.cat = preset?.cat ?? "All";
  btn.title = preset?.note ?? "No grade";
  const c = document.createElement("canvas");
  c.width = 300;
  c.height = 225;
  const label = document.createElement("span");
  label.textContent = preset?.name ?? "Original";
  btn.append(c, label);
  btn.addEventListener("click", () => applyPreset(preset));
  // Hovering previews the look full-size on the main canvas.
  btn.addEventListener("pointerenter", (e) => {
    if (e.pointerType !== "mouse" || !state.source) return;
    state.peek = paramsForPreset(preset);
    $("peek").textContent = `Previewing: ${preset?.name ?? "Original"}`;
    $("peek").hidden = false;
    requestDraw();
  });
  btn.addEventListener("pointerleave", () => {
    if (!state.peek) return;
    state.peek = null;
    $("peek").hidden = true;
    requestDraw();
  });
  btn.hidden = state.category !== "All" && preset?.cat !== state.category && preset !== null;
  $("presets").append(btn);
  thumbs.set(preset, c);
}
for (const preset of [null, ...PRESETS]) addPresetButton(preset);

// The "Import .cube" tile lives in My LUTs.
{
  const tile = document.createElement("button");
  tile.className = "preset import-tile";
  tile.id = "importTile";
  tile.innerHTML = `<span class="import-plus" aria-hidden="true"><svg viewBox="0 0 24 24"><path d="M12 5v14M5 12h14"/></svg></span><span>Import .cube</span>`;
  tile.addEventListener("click", () => $("lutFile").click());
  $("presets").prepend(tile);
}

function showCategory(cat) {
  state.category = cat;
  document.querySelectorAll(".cat").forEach((el) => el.setAttribute("aria-selected", el.textContent === cat));
  document.querySelectorAll(".preset").forEach((el) => {
    el.hidden = cat !== "All" && el.dataset.cat !== cat && el.dataset.id !== "";
  });
  $("importTile").hidden = cat !== "My LUTs";
  // keep Original first, then the import tile, then the looks
  if (cat === "My LUTs") $("presets").querySelector('.preset[data-id=""]').after($("importTile"));
  $("presets").scrollLeft = 0;
}
function addCategory(cat, after) {
  if ([...document.querySelectorAll(".cat")].some((el) => el.textContent === cat)) return;
  const b = document.createElement("button");
  b.className = "cat";
  b.setAttribute("role", "tab");
  b.textContent = cat;
  b.addEventListener("click", () => showCategory(cat));
  const anchor = after && [...document.querySelectorAll(".cat")].find((el) => el.textContent === after);
  if (anchor) anchor.after(b); else $("cats").append(b);
}
for (const cat of CATEGORIES) addCategory(cat);
// the richest collections sit up front, right after Cinema Print
["Film Emulation", "Film Lab", "B&W Film", "My LUTs"].reduce((prev, cat) => (addCategory(cat, prev), cat), "Cinema Print");
showCategory(state.category);

// ---------------------------------------------------------------- palette grade

for (const pal of [{ id: "none", name: "None", hues: [] }, ...PALETTES]) {
  const b = document.createElement("button");
  b.className = "palette";
  b.dataset.hues = pal.hues.join(",");
  b.innerHTML = `<span class="dots">${pal.hues.map((h) => `<i style="background:${hueSwatch(h, 0.7, 0.14)}"></i>`).join("")}</span>${pal.name}`;
  b.addEventListener("click", () => {
    state.params.palette = [...pal.hues];
    state.params.paletteAmt = pal.hues.length ? state.params.paletteAmt || 60 : 0;
    if (state.presetId) state.presetId = "custom";
    syncAll();
    onParamsChanged();
  });
  $("palettes").append(b);
}

$("letterbox").addEventListener("change", (e) => {
  state.params.letterbox = +e.target.value;
  requestDraw();
});

// ---------------------------------------------------------------- text: titles and subtitles
// Editing works on the photo itself, like a phone editing app: tap a style to
// add text (the editor opens), drag it anywhere, pinch to resize and turn it,
// tap it to change the words, style and colour.

const userFonts = []; // { id, name, family } fonts the user imported (kept on this device)

/** Index of the text layer under a pointer event, or -1. Works for turned text. */
function textHit(e) {
  if (!textBoxes.length) return -1;
  const r = canvas.getBoundingClientRect();
  for (let i = textBoxes.length - 1; i >= 0; i--) {
    const b = textBoxes[i];
    // pointer in output pixels, then undo the layer's rotation about its centre
    let px = ((e.clientX - r.left) / r.width) * b.W, py = ((e.clientY - r.top) / r.height) * b.H;
    if (b.rot) {
      const c = Math.cos(-b.rot), s = Math.sin(-b.rot), dx = px - b.cx, dy = py - b.cy;
      px = b.cx + dx * c - dy * s;
      py = b.cy + dx * s + dy * c;
    }
    // a little extra margin so small subtitles are easy to grab with a finger
    const m = 0.03 * Math.min(b.W, b.H);
    if (px >= b.x0 - m && px <= b.x1 + m && py >= b.y0 - m && py <= b.y1 + m) return i;
  }
  return -1;
}

function selectText(i) {
  state.textSel = i;
  syncTextUi();
  placeTextFrame();
}

function syncTextUi() {
  const t = state.texts[state.textSel];
  document.querySelectorAll(".text-style").forEach((b) => b.classList.toggle("active", !!t && b.dataset.id === t.style));
}

/** The dashed frame around the selected text (preview only, never exported). */
function placeTextFrame() {
  const f = $("textFrame");
  const b = textBoxes[state.textSel];
  if (!b || !state.texts[state.textSel] || document.body.classList.contains("fullview")) { f.hidden = true; return; }
  const r = canvas.getBoundingClientRect(), st = $("stage").getBoundingClientRect();
  const k = r.width / b.W;
  const bx = r.left - st.left + b.x0 * k, by = r.top - st.top + b.y0 * k;
  const cx = r.left - st.left + b.cx * k, cy = r.top - st.top + b.cy * k;
  Object.assign(f.style, {
    left: `${bx}px`, top: `${by}px`, width: `${(b.x1 - b.x0) * k}px`, height: `${(b.y1 - b.y0) * k}px`,
    // turn about the layer's centre, as the text itself is
    transformOrigin: `${cx - bx}px ${cy - by}px`, transform: `rotate(${b.rot}rad)`,
  });
  f.hidden = false;
}
$("tfDelete").addEventListener("pointerdown", (e) => e.stopPropagation());
$("tfDelete").addEventListener("click", () => removeText(state.textSel));

function removeText(i) {
  if (i < 0 || !state.texts[i]) return;
  state.texts.splice(i, 1);
  selectText(-1);
  onTextChanged();
}

function addText(styleId) {
  const st = styleById(styleId);
  state.texts.push({ style: st.id, text: st.sample, x: 0.5, y: st.y ?? 0.5, scale: 1, rot: 0, font: null, color: st.color ?? "#ffffff" });
  selectText(state.texts.length - 1);
  onTextChanged();
}

/** Restyle a layer, keeping the user's words (the sample text follows the style). */
function restyle(t, styleId) {
  const old = styleById(t.style), st = styleById(styleId);
  if (t.text === old.sample) t.text = st.sample;
  if ((old.y ?? 0.5) !== (st.y ?? 0.5) && t.y === (old.y ?? 0.5)) t.y = st.y ?? 0.5;
  t.style = st.id;
}

// Style gallery in the panel: restyle the selected text, or add a new one
// (and open the editor straight away, ready to type).
for (const st of TEXT_STYLES) {
  const b = document.createElement("button");
  b.className = "text-style";
  b.dataset.id = st.id;
  b.title = st.ref;
  const c = document.createElement("canvas");
  c.width = 320;
  c.height = 190;
  const label = document.createElement("span");
  label.textContent = st.name;
  b.append(c, label);
  b.addEventListener("click", () => {
    const t = state.texts[state.textSel];
    // like a phone editor: the default text lands on the photo, centred; tap it to edit
    if (!t) { addText(st.id); return; }
    restyle(t, st.id);
    syncTextUi();
    onTextChanged();
  });
  $("textStyles").append(b);
}
{
  const add = document.createElement("button");
  add.className = "text-style text-add";
  add.innerHTML = `<span class="text-add-plus" aria-hidden="true">+</span><span>New text</span>`;
  add.addEventListener("click", () => addText(state.texts[state.textSel]?.style ?? "glou"));
  $("textStyles").append(add);
}

function paintStyleTiles() {
  const scratch = document.createElement("canvas");
  scratch.width = 320;
  scratch.height = 190;
  for (const b of document.querySelectorAll(".text-style[data-id]")) {
    const st = styleById(b.dataset.id);
    const ctx = b.querySelector("canvas").getContext("2d");
    const g = ctx.createLinearGradient(0, 0, 320, 190);
    g.addColorStop(0, "#2b3222");
    g.addColorStop(1, "#12140e");
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, 320, 190);
    // previews: the style's own sample, drawn large enough to read on a small tile
    const sample = st.plain ? st.sample.split("\n").pop() : st.sample;
    const layer = { style: st.id, text: sample, x: 0.5, y: 0.5, scale: st.plain ? 2.3 : 2.05, color: st.color };
    // wide styles (Akira, Baskerville) shrink until they fit the tile
    for (let i = 0; i < 6; i++) {
      const [b] = drawTextLayers(scratch.getContext("2d"), 320, 190, [layer]);
      const over = Math.max((b.x1 - b.x0) / 296, (b.y1 - b.y0) / 176);
      if (over <= 1) break;
      layer.scale /= over;
    }
    ctx.drawImage(scratch, 0, 0);
  }
}
loadTextFonts().then(() => { paintStyleTiles(); onTextChanged(); });

// ---- the on-photo editor: words, style, colour, font
let editing = null; // { i, before, isNew }
for (const st of TEXT_STYLES) {
  const b = document.createElement("button");
  b.className = "te-style";
  b.dataset.id = st.id;
  b.textContent = st.name;
  b.setAttribute("role", "radio");
  b.addEventListener("click", () => {
    const t = state.texts[editing?.i];
    if (!t) return;
    restyle(t, st.id);
    $("teInput").value = t.text;
    syncEditor();
    onTextChanged();
  });
  $("teStyles").append(b);
}
for (const [hex, name] of TEXT_COLORS) {
  const b = document.createElement("button");
  b.className = "te-color";
  b.dataset.color = hex;
  b.title = name;
  b.setAttribute("aria-label", name);
  b.setAttribute("role", "radio");
  b.style.background = hex;
  b.addEventListener("click", () => {
    const t = state.texts[editing?.i];
    if (!t) return;
    t.color = hex;
    syncEditor();
    onTextChanged();
  });
  $("teColors").append(b);
}

function syncEditor() {
  const t = state.texts[editing?.i];
  if (!t) return;
  const st = styleById(t.style);
  document.querySelectorAll(".te-style").forEach((b) => b.setAttribute("aria-checked", b.dataset.id === t.style));
  document.querySelectorAll(".te-color").forEach((b) => b.setAttribute("aria-checked", b.dataset.color === (t.color || "#ffffff")));
  // the typing box previews the chosen font and colour
  Object.assign($("teInput").style, {
    fontFamily: `"${t.font || st.family}"`, fontWeight: st.weight ?? 400, color: t.color || "#fff",
    letterSpacing: st.track ? `${st.track}em` : "",
    fontSize: st.plain ? "20px" : "40px", lineHeight: st.plain ? "1.5" : "1.05",
    background: st.box ? st.boxColor : "transparent",
  });
  sizeEditorInput();
  $("teFont").replaceChildren(
    new Option(`Built-in (${st.ref === st.name ? st.name : st.ref + " look-alike"})`, ""),
    ...userFonts.map((f) => new Option(f.name, f.family)),
    new Option("Import a font…", "__import"),
  );
  $("teFont").value = t.font ?? "";
}

/** Keeps the editor filling the visible screen, so the tools sit just above the keyboard. */
function fitEditorToViewport() {
  const vv = window.visualViewport;
  if (!vv || $("textEditor").hidden) return;
  Object.assign($("textEditor").style, { top: `${vv.offsetTop}px`, height: `${vv.height}px` });
}
window.visualViewport?.addEventListener("resize", fitEditorToViewport);
window.visualViewport?.addEventListener("scroll", fitEditorToViewport);

/** Grows the centred text box with its lines, like a story editor. */
function sizeEditorInput() {
  const ta = $("teInput");
  ta.style.height = "auto";
  ta.style.height = `${Math.min(ta.scrollHeight, window.innerHeight * 0.45)}px`;
}

function openTextEditor(i, isNew = false) {
  const t = state.texts[i];
  if (!t) return;
  selectText(i);
  editing = { i, before: { ...t }, isNew };
  $("teInput").value = t.text;
  syncEditor();
  $("textEditor").hidden = false;
  document.body.classList.add("editing-text");
  fitEditorToViewport();
  sizeEditorInput();
  $("teInput").focus();
  if (isNew) $("teInput").select();
}
function closeTextEditor(commit) {
  if (!editing) return;
  const t = state.texts[editing.i];
  if (t && !commit) {
    if (editing.isNew) state.texts.splice(editing.i, 1);
    else Object.assign(t, editing.before);
  } else if (t && !t.text.trim()) state.texts.splice(editing.i, 1); // empty text: remove it
  editing = null;
  $("textEditor").hidden = true;
  document.body.classList.remove("editing-text");
  $("teInput").blur();
  if (!state.texts[state.textSel]) state.textSel = -1;
  syncTextUi();
  onTextChanged();
}
$("teInput").addEventListener("input", (e) => {
  const t = state.texts[editing?.i];
  if (!t) return;
  t.text = e.target.value;
  sizeEditorInput();
  onTextChanged();
});
document.querySelector(".te-middle").addEventListener("click", (e) => { if (e.target !== $("teInput")) $("teInput").focus(); });
$("teDone").addEventListener("click", () => closeTextEditor(true));
$("teCancel").addEventListener("click", () => closeTextEditor(false));
$("teRemove").addEventListener("click", () => {
  if (!editing) return;
  const i = editing.i;
  editing = null;
  $("textEditor").hidden = true;
  document.body.classList.remove("editing-text");
  removeText(i);
});
$("teFont").addEventListener("change", (e) => {
  const t = state.texts[editing?.i];
  if (!t) return;
  if (e.target.value === "__import") { e.target.value = t.font ?? ""; $("fontFile").click(); return; }
  t.font = e.target.value || null;
  syncEditor();
  onTextChanged();
});
window.addEventListener("keydown", (e) => { if (editing && e.key === "Escape") closeTextEditor(false); });

// Your own fonts (for example the exact Gloucester MT or Vivaldi): loaded from
// a file, kept on this device only, offered in the editor's Font list.
async function addUserFont(rec) {
  const family = await registerUserFont(rec.id, rec.data);
  userFonts.push({ id: rec.id, name: rec.name, family });
  return family;
}
$("fontImport").addEventListener("click", () => $("fontFile").click());
$("fontFile").addEventListener("change", async (e) => {
  const files = [...e.target.files];
  e.target.value = "";
  let family = null;
  for (const file of files) {
    try {
      const rec = { id: `font-${Date.now()}-${Math.round(Math.random() * 1e6)}`, name: file.name.replace(/\.(ttf|otf|woff2?)$/i, ""), data: await file.arrayBuffer() };
      family = await addUserFont(rec);
      try { await dbPut(rec, FONT_STORE); } catch { /* private browsing: this session only */ }
    } catch {
      alert(`${file.name}: this font file couldn't be read.`);
    }
  }
  const t = state.texts[editing?.i ?? state.textSel];
  if (family && t) { t.font = family; onTextChanged(); }
  syncEditor();
});
dbAll(FONT_STORE).then(async (recs) => {
  for (const rec of recs) { try { await addUserFont(rec); } catch { /* skip a broken file */ } }
}).catch(() => { /* IndexedDB unavailable */ });

// ---------------------------------------------------------------- copy a look

function imageDataOf(source, w, h, maxSide = 200) {
  const s = Math.min(1, maxSide / Math.max(w, h));
  const c = document.createElement("canvas");
  c.width = Math.max(1, Math.round(w * s));
  c.height = Math.max(1, Math.round(h * s));
  const ctx = c.getContext("2d", { willReadFrequently: true });
  ctx.drawImage(source, 0, 0, c.width, c.height);
  return ctx.getImageData(0, 0, c.width, c.height);
}

/**
 * Where light rays should come from: the brightest soft region of the frame
 * (a window, sun or gap in the canopy), with a gentle preference for the top.
 */
function findLightSource() {
  const src = state.source.kind === "image" ? state.source.bitmap : video;
  const d = imageDataOf(src, state.source.width, state.source.height, 48);
  const { width: w, height: h, data } = d;
  const lum = new Float32Array(w * h);
  for (let i = 0; i < w * h; i++) lum[i] = 0.2126 * data[i * 4] + 0.7152 * data[i * 4 + 1] + 0.0722 * data[i * 4 + 2];
  let best = -1, bx = 0.5, by = 0.15;
  for (let y = 2; y < h - 2; y++)
    for (let x = 2; x < w - 2; x++) {
      let s = 0;
      for (let dy = -2; dy <= 2; dy++) for (let dx = -2; dx <= 2; dx++) s += lum[(y + dy) * w + x + dx];
      s *= 1.15 - 0.3 * (y / h);
      if (s > best) { best = s; bx = x / w; by = y / h; }
    }
  return [bx, by];
}

function sourceStats() {
  const src = state.source.kind === "image" ? state.source.bitmap : video;
  return labStats(imageDataOf(src, state.source.width, state.source.height));
}

$("refFile").addEventListener("change", async (e) => {
  const file = e.target.files[0];
  e.target.value = "";
  if (!file) return;
  let bmp;
  try {
    bmp = await createImageBitmap(file);
  } catch {
    alert("That reference image format is not supported by your browser.");
    return;
  }
  state.refStats = labStats(imageDataOf(bmp, bmp.width, bmp.height));
  bmp.close();
  const thumb = $("refThumb");
  if (thumb.src) URL.revokeObjectURL(thumb.src);
  thumb.src = URL.createObjectURL(file);
  thumb.hidden = false;
  $("refClear").hidden = false;
  $("refPick").textContent = "Change…";
  if (state.source) {
    state.params.match = { src: sourceStats(), ref: state.refStats };
    onParamsChanged();
    renderThumbnails();
  }
});

$("refClear").addEventListener("click", () => {
  state.refStats = null;
  state.params.match = null;
  $("refThumb").hidden = true;
  $("refClear").hidden = true;
  $("refPick").textContent = "Choose reference…";
  onParamsChanged();
  renderThumbnails();
});

/** Small cover-cropped copy of the current source, for thumbnails and auto. */
function sampleSource(w = 240, h = 180) {
  const c = document.createElement("canvas");
  c.width = w;
  c.height = h;
  const ctx = c.getContext("2d", { willReadFrequently: true });
  const src = state.source.kind === "image" ? state.source.bitmap : video;
  const sw = state.source.width, sh = state.source.height;
  const s = Math.max(w / sw, h / sh);
  ctx.drawImage(src, (w - sw * s) / 2, (h - sh * s) / 2, sw * s, sh * s);
  return c;
}

// Thumbnails render a few at a time (visible collection first) so the app
// stays responsive with 120+ looks on a phone.
let thumbJob = 0;
async function renderThumbnails() {
  if (!state.source) return;
  const job = ++thumbJob;
  const sample = sampleSource();
  thumbRenderer ??= new Renderer(thumbCanvas);
  thumbCanvas.width = sample.width;
  thumbCanvas.height = sample.height;
  thumbRenderer.setSource(sample, sample.width, sample.height);
  const visible = (preset) => preset === null || state.category === "All" || preset.cat === state.category;
  const order = [...thumbs].sort(([a], [b]) => visible(b) - visible(a));
  for (let i = 0; i < order.length; i++) {
    if (job !== thumbJob) return;
    const [preset, target] = order[i];
    const p = paramsForPreset(preset);
    thumbRenderer.setLut(buildLut(p, 17), 17);
    thumbRenderer.render({ ...shaderOpts(p), intensity: 1, grain: 0, letterbox: 0 });
    target.getContext("2d").drawImage(thumbCanvas, 0, 0, target.width, target.height);
    if (i % 6 === 5) await new Promise((r) => setTimeout(r, 0));
  }
}

$("auto").addEventListener("click", () => {
  if (!state.source) return;
  const prev = state.autoOn ? state.auto : { exposure: 0, temperature: 0, tint: 0 };
  state.autoOn = !state.autoOn;
  if (state.autoOn) {
    const s = sampleSource(256, 192);
    state.auto = autoCorrect(s.getContext("2d").getImageData(0, 0, s.width, s.height));
  }
  const next = state.autoOn ? state.auto : { exposure: 0, temperature: 0, tint: 0 };
  for (const k of ["exposure", "temperature", "tint"])
    state.params[k] = Math.round((state.params[k] - prev[k] + next[k]) * 100) / 100;
  syncAll();
  onParamsChanged();
  renderThumbnails();
});

$("reset").addEventListener("click", () => {
  state.autoOn = false;
  if (state.refStats) $("refClear").click();
  state.params = defaultParams();
  state.presetId = null;
  syncAll();
  onParamsChanged();
  renderThumbnails();
});

// ---------------------------------------------------------------- rendering

let lutDirty = true;
let frameQueued = false;

function onParamsChanged() {
  lutDirty = true;
  requestDraw();
}

function requestDraw() {
  if (frameQueued) return;
  frameQueued = true;
  requestAnimationFrame(() => {
    frameQueued = false;
    draw();
  });
}

function shaderOpts(p = state.params) {
  return {
    intensity: p.intensity / 100,
    vignette: p.vignette / 100,
    grain: p.grain / 100,
    halation: p.halation / 100,
    clarity: p.clarity / 100,
    dehaze: p.dehaze / 100,
    glow: p.glow / 100,
    rays: p.rays / 100,
    lightPos: state.lightPos,
    letterbox: p.letterbox,
  };
}

// ---------------------------------------------------------------- text overlay

const overlay = document.createElement("canvas");
let textVersion = 0; // bumped on every text change
let textBoxes = []; // normalised boxes of the layers, from the last preview draw

function onTextChanged() {
  textVersion++;
  requestDraw();
}

/** Keeps a renderer's text layer in step with state.texts at a given output size. */
function syncOverlay(r, w, h, target) {
  if (!state.texts.length) {
    if (r.hasText) r.setOverlay(null);
    r._overlayKey = "";
    if (target === overlay) textBoxes = [];
    return;
  }
  const key = `${textVersion}:${w}x${h}`;
  if (r._overlayKey === key) return;
  target.width = w;
  target.height = h;
  const boxes = drawTextLayers(target.getContext("2d"), w, h, state.texts);
  if (target === overlay) textBoxes = boxes;
  r.setOverlay(target);
  r._overlayKey = key;
}

let lutParams = null; // the params object the uploaded LUT was built from

function draw() {
  if (!state.source || !renderer) return;
  const p = state.peek ?? state.params;
  if (lutDirty || lutParams !== p) {
    renderer.setLut(buildLut(p), LUT_SIZE);
    lutParams = p;
    lutDirty = false;
  }
  fitCanvas();
  syncOverlay(renderer, canvas.width, canvas.height, overlay);
  placeTextFrame();
  const showOriginal = state.holdOriginal || state.viewMode === "original";
  const split = showOriginal ? 1.01 : state.viewMode === "split" ? +(canvas.dataset.split ?? 0.5) : -1;
  placeSplitHandle();
  $("modeTag").hidden = !showOriginal;
  renderer.render({ ...shaderOpts(p), seed: video.currentTime % 1, split });
}

// Fill the stage: the largest size that fits with a small margin, centred,
// then apply the user's zoom and pan. The backing store matches device pixels
// (capped at the source size) so zooming in shows real detail, not blur.
const view = { zoom: 1, panX: 0, panY: 0 };

function fitCanvas() {
  const stage = $("stage");
  const pad = document.body.classList.contains("fullview") ? 0 : IS_TOUCH ? 4 : 16;
  const SW = stage.clientWidth, SH = stage.clientHeight;
  const bw = Math.max(1, SW - pad * 2), bh = Math.max(1, SH - pad * 2);
  const { width: sw, height: sh } = state.source;
  const fit = Math.min(bw / sw, bh / sh);
  const cssScale = fit * view.zoom;
  const cw = sw * cssScale, ch = sh * cssScale;
  const maxX = Math.max(0, (cw - SW) / 2), maxY = Math.max(0, (ch - SH) / 2);
  view.panX = Math.min(maxX, Math.max(-maxX, view.panX));
  view.panY = Math.min(maxY, Math.max(-maxY, view.panY));
  Object.assign(canvas.style, {
    width: `${cw}px`, height: `${ch}px`,
    left: `${(SW - cw) / 2 + view.panX}px`, top: `${(SH - ch) / 2 + view.panY}px`,
  });
  let px = Math.min(cssScale * (window.devicePixelRatio || 1), 1);
  px = Math.min(px, Math.sqrt(MAX_CANVAS_PIXELS / 2 / (sw * sh)));
  const w = Math.max(1, Math.round(sw * px)), h = Math.max(1, Math.round(sh * px));
  if (canvas.width !== w || canvas.height !== h) {
    canvas.width = w;
    canvas.height = h;
  }
}
new ResizeObserver(requestDraw).observe($("stage"));

function setZoom(zoom, cx, cy) {
  // keep the point under (cx, cy) — relative to the stage centre — fixed
  const z = Math.min(8, Math.max(1, zoom));
  const k = z / view.zoom;
  view.panX = cx - (cx - view.panX) * k;
  view.panY = cy - (cy - view.panY) * k;
  view.zoom = z;
  if (z === 1) view.panX = view.panY = 0;
  requestDraw();
}

const setSplitFromEvent = (e) => {
  const r = canvas.getBoundingClientRect();
  canvas.dataset.split = Math.min(1, Math.max(0, (e.clientX - r.left) / r.width));
  requestDraw();
};
// Compare control: one clear choice between the edit, the original, or a
// draggable before/after split.
function setViewMode(mode) {
  state.viewMode = mode;
  state.split = mode === "split";
  $("viewMode").dataset.mode = mode;
  document.querySelectorAll("#viewMode button").forEach((b) => b.setAttribute("aria-checked", b.dataset.mode === mode));
  $("stage").style.cursor = state.split ? "ew-resize" : "";
  requestDraw();
}
document.querySelectorAll("#viewMode button").forEach((b) => b.addEventListener("click", () => setViewMode(b.dataset.mode)));
// Taps on the control must not reach the stage's press-and-hold gesture.
$("viewMode").addEventListener("pointerdown", (e) => e.stopPropagation());

// Full-screen preview: the graded picture fills the screen, drawn at the
// display's real pixel density (fitCanvas sizes the canvas to device pixels),
// so the finished look can be checked without exporting. Pinch-zoom, pan and
// press-and-hold for the original all keep working.
let fullscreenRequested = false;
function setFullView(on) {
  document.body.classList.toggle("fullview", on);
  if ($("fullClose")) $("fullClose").hidden = !on;
  if ($("fullBack")) $("fullBack").hidden = !on;
  if ($("fsHint")) $("fsHint").hidden = !on;
  view.zoom = 1;
  view.panX = view.panY = 0;
  if (on) {
    // Real browser full screen where allowed (iPhone Safari keeps its bars).
    const el = document.documentElement;
    const req = el.requestFullscreen ?? el.webkitRequestFullscreen;
    if (req) { fullscreenRequested = true; Promise.resolve(req.call(el)).catch(() => (fullscreenRequested = false)); }
    setTimeout(() => { if ($("fsHint")) $("fsHint").hidden = true; }, 2600);
  } else if (fullscreenRequested) {
    fullscreenRequested = false;
    if (document.fullscreenElement || document.webkitFullscreenElement) (document.exitFullscreen ?? document.webkitExitFullscreen)?.call(document)?.catch?.(() => {});
  }
  requestDraw();
}
// Optional chaining: an older cached page without these buttons must still work.
for (const id of ["fullView", "fullClose", "fullBack"]) $(id)?.addEventListener("pointerdown", (e) => e.stopPropagation());
$("fullBack")?.addEventListener("click", () => setFullView(false));
$("fullView")?.addEventListener("click", () => setFullView(true));
$("fullClose")?.addEventListener("click", () => setFullView(false));
document.addEventListener("fullscreenchange", () => {
  if (!document.fullscreenElement && fullscreenRequested && document.body.classList.contains("fullview")) {
    fullscreenRequested = false;
    setFullView(false);
  }
});
window.addEventListener("keydown", (e) => { if (e.key === "Escape" && document.body.classList.contains("fullview")) setFullView(false); });

function placeSplitHandle() {
  const h = $("splitHandle");
  h.hidden = state.viewMode !== "split" || !state.source;
  if (h.hidden) return;
  const r = canvas.getBoundingClientRect(), st = $("stage").getBoundingClientRect();
  h.style.left = `${r.left - st.left + r.width * +(canvas.dataset.split ?? 0.5)}px`;
  h.style.top = `${Math.max(0, r.top - st.top)}px`;
  h.style.bottom = `${Math.max(0, st.bottom - r.bottom)}px`;
}
const hold = (on) => { state.holdOriginal = on; requestDraw(); };

// Stage gestures, phone-editor style:
//   press & hold       → show the original (like VSCO / Lightroom mobile)
//   pinch / wheel      → zoom up to 8×, to check fine detail
//   drag when zoomed   → pan
//   double-tap         → toggle fit / 2.5×
//   drag in split view → move the before/after divider
{
  const stage = $("stage");
  const pts = new Map();
  let mode = null, holdTimer = 0, pinch = null, moved = 0, lastTap = { t: 0, x: 0, y: 0 }, downAt = 0, textPinch = null;
  const rel = (x, y) => {
    const r = stage.getBoundingClientRect();
    return [x - r.left - r.width / 2, y - r.top - r.height / 2];
  };
  const endHold = () => { clearTimeout(holdTimer); if (state.holdOriginal) hold(false); };

  stage.addEventListener("pointerdown", (e) => {
    if (!state.source) return;
    // no follow-up mouse events: a tap that opens the text editor must not
    // take the keyboard focus straight back from it
    if (e.pointerType !== "mouse") e.preventDefault();
    stage.setPointerCapture(e.pointerId);
    pts.set(e.pointerId, [e.clientX, e.clientY]);
    moved = 0;
    if (pts.size === 1) downAt = performance.now();
    if (pts.size === 2 && state.texts[state.textSel] && (mode === "text" || document.body.dataset.mtab === "text")) {
      // two fingers on selected text: resize and turn it instead of zooming the photo
      endHold();
      const [[x1, y1], [x2, y2]] = [...pts.values()];
      const t = state.texts[state.textSel];
      textPinch = { d: Math.hypot(x2 - x1, y2 - y1), a: Math.atan2(y2 - y1, x2 - x1), scale: t.scale, rot: t.rot || 0 };
      mode = "textpinch";
    } else if (pts.size === 2) {
      endHold();
      const [[x1, y1], [x2, y2]] = [...pts.values()];
      pinch = { d: Math.hypot(x2 - x1, y2 - y1), zoom: view.zoom, mid: rel((x1 + x2) / 2, (y1 + y2) / 2), pan: [view.panX, view.panY] };
      mode = "pinch";
    } else if (pts.size === 1) {
      const hit = textHit(e);
      if (hit >= 0) { mode = "text"; selectText(hit); }
      else if (state.split && view.zoom === 1) { mode = "split"; setSplitFromEvent(e); }
      else if (view.zoom > 1) mode = "pan";
      else { mode = "hold"; holdTimer = setTimeout(() => hold(true), 160); }
    }
  });
  stage.addEventListener("pointermove", (e) => {
    const prev = pts.get(e.pointerId);
    if (!prev) return;
    pts.set(e.pointerId, [e.clientX, e.clientY]);
    moved += Math.abs(e.clientX - prev[0]) + Math.abs(e.clientY - prev[1]);
    if (mode === "textpinch" && pts.size === 2) {
      const [[x1, y1], [x2, y2]] = [...pts.values()];
      const t = state.texts[state.textSel];
      if (t) {
        t.scale = Math.min(6, Math.max(0.2, textPinch.scale * (Math.hypot(x2 - x1, y2 - y1) / textPinch.d)));
        let rot = textPinch.rot + Math.atan2(y2 - y1, x2 - x1) - textPinch.a;
        // settle onto straight when close, so text is easy to level again
        if (Math.abs(((rot + Math.PI) % (2 * Math.PI)) - Math.PI) < 0.06) rot = 0;
        t.rot = rot;
        onTextChanged();
      }
    } else if (mode === "pinch" && pts.size === 2) {
      const [[x1, y1], [x2, y2]] = [...pts.values()];
      const z = Math.min(8, Math.max(1, pinch.zoom * (Math.hypot(x2 - x1, y2 - y1) / pinch.d)));
      const mid = rel((x1 + x2) / 2, (y1 + y2) / 2);
      const k = z / pinch.zoom;
      view.zoom = z;
      view.panX = mid[0] - (pinch.mid[0] - pinch.pan[0]) * k;
      view.panY = mid[1] - (pinch.mid[1] - pinch.pan[1]) * k;
      if (z === 1) view.panX = view.panY = 0;
      requestDraw();
    } else if (mode === "pan") {
      view.panX += e.clientX - prev[0];
      view.panY += e.clientY - prev[1];
      requestDraw();
    } else if (mode === "split") setSplitFromEvent(e);
    else if (mode === "text") {
      // drag the title / subtitle; positions are fractions of the frame
      const r = canvas.getBoundingClientRect(), t = state.texts[state.textSel];
      if (t) {
        t.x = Math.min(1, Math.max(0, t.x + (e.clientX - prev[0]) / r.width));
        t.y = Math.min(1, Math.max(0, t.y + (e.clientY - prev[1]) / r.height));
        onTextChanged();
      }
    } else if (mode === "hold" && moved > 12) endHold();
  });
  const up = (e) => {
    if (!pts.has(e.pointerId)) return;
    pts.delete(e.pointerId);
    endHold();
    if (pts.size === 0) {
      const tap = moved < 8 && e.type === "pointerup" && performance.now() - downAt < 450;
      if (mode === "text" && tap) openTextEditor(state.textSel); // tap on text: edit it
      else if (mode === "hold" && tap && state.textSel >= 0) selectText(-1); // tap elsewhere: deselect
      if (mode !== "pinch" && mode !== "text" && mode !== "textpinch" && moved < 10 && e.type === "pointerup") {
        const now = performance.now();
        if (now - lastTap.t < 300 && Math.hypot(e.clientX - lastTap.x, e.clientY - lastTap.y) < 30) {
          const [cx, cy] = rel(e.clientX, e.clientY);
          setZoom(view.zoom > 1 ? 1 : 2.5, cx, cy);
          lastTap.t = 0;
        } else lastTap = { t: now, x: e.clientX, y: e.clientY };
      }
      mode = null;
    } else if (pts.size === 1) mode = mode === "textpinch" ? "text" : view.zoom > 1 ? "pan" : null;
  };
  for (const ev of ["pointerup", "pointercancel", "lostpointercapture"]) stage.addEventListener(ev, up);
  stage.addEventListener("wheel", (e) => {
    if (!state.source) return;
    e.preventDefault();
    const t = state.texts[state.textSel];
    if (t && textHit(e) === state.textSel) {
      t.scale = Math.min(6, Math.max(0.2, t.scale * Math.exp(-e.deltaY * 0.0015)));
      onTextChanged();
      return;
    }
    const [cx, cy] = rel(e.clientX, e.clientY);
    setZoom(view.zoom * Math.exp(-e.deltaY * 0.0015), cx, cy);
  }, { passive: false });
  stage.addEventListener("contextmenu", (e) => e.preventDefault());
}

// ---------------------------------------------------------------- phone tabs

document.querySelectorAll("#mtabs button").forEach((b) =>
  b.addEventListener("click", () => {
    document.body.dataset.mtab = b.dataset.tab;
    document.querySelectorAll("#mtabs button").forEach((x) => x.setAttribute("aria-selected", x === b));
    $("panel").scrollTop = 0;
  }),
);

window.addEventListener("keydown", (e) => { if (e.key === "\\" && !e.repeat) hold(true); });
window.addEventListener("keyup", (e) => { if (e.key === "\\") hold(false); });

// ---------------------------------------------------------------- loading

// ---------------------------------------------------------------- your picks
// A web page can't tell the phone's photo picker where to open (it always
// starts at the top), so everything opened this session stays one tap away
// here: going back to an earlier photo never needs the gallery again.
const roll = []; // { key, file, el }
const fileKey = (f) => `${f.name}|${f.size}|${f.lastModified}`;

function addToRoll(files) {
  const picked = [];
  for (const file of files) {
    let entry = roll.find((r) => r.key === fileKey(file));
    if (!entry) {
      entry = { key: fileKey(file), file, el: document.createElement("button") };
      const isVideo = file.type.startsWith("video/") || (!file.type.startsWith("image/") && VIDEO_EXT.test(file.name));
      entry.el.className = `roll-item${isVideo ? " video" : ""}`;
      entry.el.title = file.name;
      entry.el.setAttribute("aria-label", file.name);
      if (!isVideo) {
        const img = new Image();
        img.decoding = "async";
        img.alt = "";
        img.src = URL.createObjectURL(file);
        entry.el.append(img);
      }
      entry.el.addEventListener("click", () => { if (state.source?.file !== file) load(file); });
      $("rollItems")?.append(entry.el);
      roll.push(entry);
    }
    picked.push(entry);
  }
  if ($("roll")) $("roll").hidden = roll.length < 2;
  return picked;
}

function markRoll(file) {
  for (const r of roll) r.el.classList.toggle("active", r.file === file);
  const entry = roll.find((r) => r.file === file);
  entry?.el.scrollIntoView({ block: "nearest", inline: "nearest" });
  // Videos get their thumbnail from the frame the preview shows.
  if (entry && state.source?.kind === "video" && !entry.el.querySelector("canvas")) {
    const c = document.createElement("canvas");
    c.width = 92; c.height = 92;
    const s = Math.max(92 / video.videoWidth, 92 / video.videoHeight);
    c.getContext("2d").drawImage(video, (92 - video.videoWidth * s) / 2, (92 - video.videoHeight * s) / 2, video.videoWidth * s, video.videoHeight * s);
    entry.el.prepend(c);
  }
}

function openPicked(files) {
  if (!files.length) return;
  const [first] = addToRoll(files);
  load(first.file);
}

$("file").addEventListener("change", (e) => {
  const files = [...e.target.files];
  // Reset so choosing the same file again still fires "change".
  e.target.value = "";
  openPicked(files);
});
const drop = $("viewer");
drop.addEventListener("dragover", (e) => { e.preventDefault(); $("drop").classList.add("dragging"); });
drop.addEventListener("dragleave", () => $("drop").classList.remove("dragging"));
drop.addEventListener("drop", (e) => {
  e.preventDefault();
  $("drop").classList.remove("dragging");
  openPicked([...e.dataTransfer.files]);
});

// Panel cards light up their edge where the pointer is.
$("panel").addEventListener("pointermove", (e) => {
  const g = e.target.closest?.(".group");
  if (!g || e.pointerType !== "mouse") return;
  const r = g.getBoundingClientRect();
  g.style.setProperty("--mx", `${e.clientX - r.left}px`);
  g.style.setProperty("--my", `${e.clientY - r.top}px`);
});

// Largest photo we keep on the GPU. iOS Safari silently fails (blank or black
// canvas) above ~16.7 MP, which is what broke some 24/48 MP iPhone photos.
const MAX_IMAGE_PIXELS = IS_IOS ? 16_777_216 : 50_000_000;

/**
 * Decodes a photo with EXIF orientation applied and returns something the GPU
 * can always take. An <img> is tried first because it honours orientation on
 * every browser and decodes HEIC on iOS; createImageBitmap is the fallback.
 * Oversized photos are resampled once, with high-quality filtering, to the
 * largest size this device can grade.
 */
async function decodeImage(file) {
  let src = null;
  const url = URL.createObjectURL(file);
  try {
    const img = new Image();
    img.decoding = "async";
    img.src = url;
    await img.decode();
    src = img;
  } catch {
    try { src = await createImageBitmap(file); } catch { /* handled below */ }
  }
  if (!src) {
    URL.revokeObjectURL(url);
    const heic = /\.(heic|heif)$/i.test(file.name) || /hei[cf]/i.test(file.type);
    throw new Error(heic
      ? "This browser can't open HEIC photos. Open BevGradz in Safari, or export the photo as JPEG first."
      : "This file couldn't be opened as a photo. Try a JPEG, PNG or HEIC image.");
  }
  const w = src.naturalWidth || src.width, h = src.naturalHeight || src.height;
  const maxSide = renderer.gl.getParameter(renderer.gl.MAX_TEXTURE_SIZE);
  const s = Math.min(1, Math.sqrt(MAX_IMAGE_PIXELS / (w * h)), maxSide / Math.max(w, h));
  if (s >= 1) return { bitmap: src, width: w, height: h, original: [w, h] };
  const c = document.createElement("canvas");
  c.width = Math.round(w * s);
  c.height = Math.round(h * s);
  const ctx = c.getContext("2d");
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = "high";
  ctx.drawImage(src, 0, 0, c.width, c.height);
  src.close?.();
  URL.revokeObjectURL(url);
  return { bitmap: c, width: c.width, height: c.height, original: [w, h] };
}

const VIDEO_EXT = /\.(mov|mp4|m4v|webm|mkv|3gp|hevc)$/i;

const once = (el, ev) => new Promise((res) => el.addEventListener(ev, res, { once: true }));

/**
 * iOS Safari won't hand over video frames until playback has started, so
 * briefly play muted (allowed without a gesture), then seek to a nice frame.
 */
const timeout = (ms) => new Promise((r) => setTimeout(r, ms));

/**
 * iOS Safari often won't start loading a video (or hand over frames) until it
 * is asked to play, so: load, start a muted play straight away (allowed
 * without a tap), wait for metadata with a timeout, then seek to a nice frame.
 */
async function primeVideo(url) {
  video.pause();
  video.muted = true;
  video.playsInline = true;
  video.src = url;
  video.load();
  const meta = new Promise((res, rej) => {
    if (video.readyState >= 1) return res();
    video.onloadedmetadata = () => res();
    video.onerror = () => rej(new Error("This video couldn't be opened. Try a different clip, or export it from Photos as Most Compatible."));
  });
  const playing = video.play().catch(() => { /* autoplay refused: seeking still loads frames */ });
  const ok = await Promise.race([meta.then(() => true), timeout(20000).then(() => false)]);
  if (!ok) throw new Error("This video is taking too long to open. Please try picking it again.");
  await Promise.race([playing, timeout(1500)]);
  video.pause();
  video.currentTime = Math.min(1, (video.duration || 1) * 0.2);
  await Promise.race([once(video, "seeked"), timeout(4000)]);
  if (video.readyState < 2) await Promise.race([once(video, "loadeddata"), timeout(3000)]);
  video.muted = false;
}

let loadToken = 0;

async function load(file) {
  if (!renderer || state.exporting) return;
  const token = ++loadToken; // a newer pick wins over a slower earlier one
  // iOS Files often hands over videos with an empty type, so trust the extension too.
  const isVideo = file.type.startsWith("video/") || (!file.type.startsWith("image/") && VIDEO_EXT.test(file.name));
  video.pause();
  // The current photo/video stays usable until the new file has opened.
  const previous = state.source;

  if (isVideo) {
    const oldUrl = video.src;
    try {
      await primeVideo(URL.createObjectURL(file));
    } catch (err) {
      if (token === loadToken) alert(err.message);
      return;
    }
    if (token !== loadToken) return;
    if (oldUrl.startsWith("blob:")) URL.revokeObjectURL(oldUrl);
    state.source = { kind: "video", file, name: file.name, width: video.videoWidth, height: video.videoHeight, fps: null };
    uploadVideoPreview();
    probeVideo(state.source);
  } else {
    let decoded;
    try {
      decoded = await decodeImage(file);
    } catch (err) {
      if (token === loadToken) alert(err.message);
      return;
    }
    if (token !== loadToken) return;
    if (video.src.startsWith("blob:")) {
      URL.revokeObjectURL(video.src);
      video.removeAttribute("src");
      video.load();
    }
    state.source = { kind: "image", file, name: file.name, ...decoded };
    renderer.setSource(decoded.bitmap, decoded.width, decoded.height);
  }
  if (previous?.bitmap && previous.bitmap !== state.source.bitmap) previous.bitmap.close?.();
  view.zoom = 1;
  view.panX = view.panY = 0;

  document.body.classList.remove("empty");
  markRoll(file);
  $("drop").hidden = true;
  $("stage").hidden = false;
  $("strip").hidden = false;
  $("viewerBar").hidden = false;
  $("videoControls").hidden = !isVideo;
  $("export").disabled = false;
  $("exportLut").disabled = false;
  $("exportLutMobile").disabled = false;
  showDims();
  if (state.autoOn) {
    state.autoOn = false;
    state.params = paramsForPreset(PRESETS.find((p) => p.id === state.presetId));
    syncAll();
  }
  if (state.refStats) state.params.match = { src: sourceStats(), ref: state.refStats };
  state.lightPos = findLightSource();
  renderThumbnails();
  onParamsChanged();
  updateTime();
}

// ---------------------------------------------------------------- video playback

// The preview only needs screen resolution. Uploading a 4K frame, building
// its mipmaps and blurring it 60–120 times a second is what made playback
// stutter, so large videos are scaled down for the preview only — exports
// always use every full-resolution frame.
const previewCanvas = document.createElement("canvas");
function uploadVideoPreview() {
  const { videoWidth: w, videoHeight: h } = video;
  const s = Math.min(1, 1920 / Math.max(w, h));
  if (s >= 1) return renderer.setSource(video, w, h);
  const pw = Math.round(w * s), ph = Math.round(h * s);
  if (previewCanvas.width !== pw || previewCanvas.height !== ph) {
    previewCanvas.width = pw;
    previewCanvas.height = ph;
  }
  previewCanvas.getContext("2d").drawImage(video, 0, 0, pw, ph);
  renderer.setSource(previewCanvas, pw, ph);
}

// Calls fn on each new video frame; browsers without requestVideoFrameCallback
// fall back to animation frames, so a missing API can't stop the app starting.
const onNextFrame = (fn) =>
  "requestVideoFrameCallback" in HTMLVideoElement.prototype ? video.requestVideoFrameCallback(fn) : requestAnimationFrame(fn);

function onVideoFrame() {
  if (state.source?.kind === "video") {
    uploadVideoPreview();
    draw();
    updateTime();
  }
  onNextFrame(onVideoFrame);
}

let mediabunny;
const loadMediabunny = () => (mediabunny ??= import("../vendor/mediabunny.min.mjs"));

/** Reads the real frame rate from the file, for the export dialog. */
async function probeVideo(source) {
  try {
    const MB = await loadMediabunny();
    const input = new MB.Input({ formats: MB.ALL_FORMATS, source: new MB.BlobSource(source.file) });
    const track = await input.getPrimaryVideoTrack();
    if (track) {
      source.fps = await measureFps(track);
      source.codec = track.codec;
      const tags = await readQuickTimeMeta(source.file).catch(() => []);
      source.camera = metaText(tags.find((t) => t.key === "com.apple.quicktime.model")) || null;
      source.duration = await input.computeDuration();
    }
    if (state.source === source) showDims();
  } catch { /* unknown container: the export falls back to real-time capture */ }
}

function showDims() {
  const src = state.source;
  const fps = src.kind !== "video" ? "" : src.fps ? `, ${Math.round(src.fps)} fps` : ", reading frame rate…";
  $("dims").textContent = `${src.width} × ${src.height}${fps}`;
}
onNextFrame(onVideoFrame);

const fmtTime = (t) => `${Math.floor(t / 60)}:${String(Math.floor(t % 60)).padStart(2, "0")}`;
function updateTime() {
  if (!video.duration) return;
  $("time").textContent = `${fmtTime(video.currentTime)} / ${fmtTime(video.duration)}`;
  if (!seeking) $("seek").value = (video.currentTime / video.duration) * 1000;
  paintFill($("seek"));
}
let seeking = false;
$("seek").addEventListener("input", (e) => {
  seeking = true;
  video.currentTime = (e.target.value / 1000) * video.duration;
});
$("seek").addEventListener("change", () => (seeking = false));
$("play").addEventListener("click", () => {
  ensureAudioGraph();
  if (video.paused) video.play(); else video.pause();
});
const setPlaying = (on) => {
  $("play").classList.toggle("playing", on);
  $("play").setAttribute("aria-label", on ? "Pause" : "Play");
};
video.addEventListener("play", () => setPlaying(true));
video.addEventListener("pause", () => setPlaying(false));
video.addEventListener("ended", () => setPlaying(false));

// Routing audio through Web Audio lets the export tap the soundtrack too.
let audio;
function ensureAudioGraph() {
  if (!audio) {
    const ctx = new AudioContext();
    const src = ctx.createMediaElementSource(video);
    const rec = ctx.createMediaStreamDestination();
    src.connect(ctx.destination);
    src.connect(rec);
    audio = { ctx, rec };
  }
  audio.ctx.resume();
  return audio;
}

// ---------------------------------------------------------------- export

const baseName = () => state.source.name.replace(/\.[^.]+$/, "");
function download(blob, name) {
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 10_000);
}

/**
 * On phones, hand the file to the share sheet so "Save Image" / "Save Video"
 * puts it straight into Photos. Sharing needs a fresh tap, so the export ends
 * with a one-button "Save" dialog.
 */
let lastExportNote = "";

/**
 * The share sheet's "Save Video/Image" can fail silently, notably the first
 * time, when iOS is still asking for permission to add to Photos. So the Save
 * box stays open after sharing and offers "Save again", and a failed share
 * never turns into a download (that lands in Files, not Photos).
 */
function deliver(blob, name) {
  const file = new File([blob], name, { type: blob.type || "video/mp4" });
  if (!(IS_TOUCH && navigator.canShare?.({ files: [file] }))) return download(blob, name);
  const isVideo = file.type.startsWith("video/");
  const what = isVideo ? "Save Video" : "Save Image";
  const note = isVideo && lastExportNote ? ` ${lastExportNote}` : "";
  lastExportNote = "";
  $("saveHint").textContent = `Tap Save, then choose “${what}” to add it to your Photos.${note}`;
  $("saveGo").textContent = "Save";
  $("saveGo").onclick = async (e) => {
    e.preventDefault();
    try {
      await navigator.share({ files: [file] });
      $("saveHint").textContent = `Saved? If it isn't in your Photos yet, tap Save again and choose “${what}”.`;
    } catch (err) {
      if (err?.name === "AbortError") {
        $("saveHint").textContent = `Tap Save, then choose “${what}” to add it to your Photos.`;
      } else {
        console.warn("Share failed:", err);
        $("saveHint").textContent = `That didn't open (${err?.name || "error"}). Tap Save again.`;
      }
    }
    $("saveGo").textContent = "Save again";
  };
  $("saveDialog").showModal();
}

/** Output size: full resolution, unless the browser's canvas limit forces a cap. */
function exportSize() {
  const { width: w, height: h } = state.source;
  const s = Math.min(1, Math.sqrt(MAX_CANVAS_PIXELS / (w * h)));
  return { w: Math.round(w * s), h: Math.round(h * s), capped: s < 1 };
}

$("exportLutMobile").addEventListener("click", () => $("exportLut").click());
$("about").addEventListener("click", () => $("aboutDialog").showModal());
$("exportLut").addEventListener("click", () => {
  // The .cube carries the colour grade at the chosen strength; vignette and
  // grain are spatial and can't live in a LUT.
  const t = state.params.intensity / 100;
  const lut = buildLut(state.params);
  const n = LUT_SIZE;
  let i = 0;
  for (let b = 0; b < n; b++)
    for (let g = 0; g < n; g++)
      for (let r = 0; r < n; r++)
        for (const c of [r, g, b]) { lut[i] = c / (n - 1) + (lut[i] - c / (n - 1)) * t; i++; }
  const name = PRESETS.find((p) => p.id === state.presetId)?.name ?? "Custom";
  download(new Blob([lutToCube(lut, n, `BevGradz ${name}`)], { type: "text/plain" }), `${baseName()}-${name.replace(/\W+/g, "-").toLowerCase()}.cube`);
});

$("export").addEventListener("click", () => {
  const isVideo = state.source.kind === "video";
  const { w, h, capped } = exportSize();
  $("photoOpts").hidden = isVideo;
  $("exportGo").textContent = capped ? "Export" : "Export full resolution";
  const fps = state.source.fps ? `${Math.round(state.source.fps)} fps` : "the original frame rate";
  $("fpsOpts").hidden = !isVideo;
  $("clipInfo").hidden = !isVideo;
  $("convertTip").hidden = true;
  if (isVideo) {
    const src = state.source;
    const codecName = { avc: "H.264", hevc: "HEVC", vp9: "VP9", av1: "AV1" }[src.codec] ?? (src.codec || "unknown codec");
    const secs = src.duration ? `${src.duration.toFixed(1)} s` : "";
    const engine = "VideoEncoder" in window ? "frame-exact export" : "real-time export only (this browser lacks WebCodecs)";
    $("clipInfo").textContent = `Your clip as received: ${src.width}×${src.height}, ${codecName}, ${src.fps ? Math.round(src.fps) + " fps" : "frame rate unknown"}${secs ? ", " + secs : ""}, ${(src.file.size / 1e6).toFixed(0)} MB. Engine: ${engine}.`;
    if (src.camera) $("clipInfo").textContent += ` Camera tags kept: ${src.camera}${/ray-ban|meta/i.test(src.camera) ? " (Instagram can still show \"Made with Ray-Ban Meta\")" : ""}.`;
    // iPhone records high frame rates in HEVC; a large clip handed over as
    // H.264 at 30 fps or less is usually a converted "Most Compatible" copy.
    $("convertTip").hidden = !(IS_IOS && src.fps && src.fps <= 31 && src.codec === "avc" && Math.max(src.width, src.height) >= 1920);
  }
  if (isVideo) {
    const src = state.source.fps || 0;
    for (const o of $("fpsTarget").options) o.disabled = +o.value !== 0 && src > 0 && +o.value <= src * 1.05;
    if ($("fpsTarget").selectedOptions[0]?.disabled) $("fpsTarget").value = "0";
    $("fpsTarget").onchange = () => $("export").click();
  }
  const target = isVideo ? +$("fpsTarget").value : 0;
  const capNote = "";
  $("exportHint").textContent = isVideo
    ? target
      ? `Creates new in-between frames with motion interpolation for smooth ${target} fps (from ${fps})${capNote}, grades every frame and keeps the original sound. Takes longer than a normal export; keep this screen open.`
      : `Grades every frame at ${w}×${h} and keeps ${fps} and the original sound. Keep this screen open until it finishes.`
    : capped
      ? `Saved at ${w}×${h} — the largest image this browser allows (original ${state.source.width}×${state.source.height}).`
      : `Saved at the original ${w}×${h} — no resizing or sharpening.`;
  if (!$("exportDialog").open) $("exportDialog").showModal();
});
// Started straight from the button tap: iOS only allows audio and playback
// to start inside a user gesture, and the video export needs both.
$("exportGo").addEventListener("click", (e) => {
  e.preventDefault();
  $("exportDialog").close();
  if (state.source.kind === "image") exportPhoto(document.querySelector('input[name="fmt"]:checked').value);
  else exportVideo().catch((err) => {
    console.error(err);
    clearTrace(); // a reported error isn't a crash
    endProgress();
    if (err?.name !== "AbortError") alert(`Export failed: ${err.message}`);
  });
});

function exportRenderer(size = exportSize()) {
  const { w, h } = size;
  const c = document.createElement("canvas");
  c.width = w;
  c.height = h;
  const r = new Renderer(c);
  r.setLut(buildLut(state.params), LUT_SIZE);
  return { c, r };
}

function exportPhoto(type) {
  const { c, r } = exportRenderer();
  r.setSource(state.source.bitmap, state.source.width, state.source.height);
  syncOverlay(r, c.width, c.height, document.createElement("canvas"));
  r.render({ ...shaderOpts(), seed: 0.37 });
  c.toBlob((blob) => {
    r.gl.getExtension("WEBGL_lose_context")?.loseContext();
    if (!blob) return alert("Export failed: this image is too large for your browser.");
    deliver(blob, `${baseName()}-bevgradz.${type === "image/png" ? "png" : "jpg"}`);
  }, type, 0.95);
}

function pickVideoMime() {
  const options = [
    ["video/mp4;codecs=avc1.640033,mp4a.40.2", "MP4 (H.264)", "mp4"],
    ["video/mp4", "MP4", "mp4"],
    ["video/webm;codecs=vp9,opus", "WebM (VP9)", "webm"],
    ["video/webm", "WebM", "webm"],
  ];
  const found = options.find(([m]) => window.MediaRecorder && MediaRecorder.isTypeSupported(m));
  return found ? { mime: found[0], label: found[1], ext: found[2] } : { mime: "", label: "browser default", ext: "webm" };
}

function startProgress(label) {
  $("progressLabel").textContent = label;
  $("progressFill").style.width = "0";
  $("progress").hidden = false;
}
function endProgress() {
  $("progress").hidden = true;
  state.exporting = null;
}

/**
 * Frame-exact export: decode every frame of the original file, grade it on the
 * GPU and re-encode it with its original timestamp, so 60 and 120 fps clips
 * keep every frame (and variable frame rate stays in sync). The soundtrack is
 * copied across untouched. Falls back to real-time capture only when the
 * browser lacks WebCodecs or the container can't be read.
 */
async function exportVideo() {
  try {
    return await exportVideoExact();
  } catch (err) {
    if (err?.name === "AbortError") throw err;
    // Smooth exports need the frame-exact path; real-time screen capture of a
    // large clip is heavy on a phone and can't create in-between frames.
    if (+$("fpsTarget").value) {
      throw new Error(`Smooth export isn't possible for this clip on this device (${err.message}). Try Original frame rate.`);
    }
    console.warn("Frame-exact export unavailable, using real-time capture:", err);
    return exportVideoRealtime();
  }
}



/**
 * Keeps the clip's frame rate and finds the largest size this device can
 * encode at that rate: asks the encoder directly for each size, HEVC first
 * above 60 fps (H.264 levels stop at 4K60; iPhone records 4K120 in HEVC).
 */
// Representative codec strings, only for asking the browser about hardware support.
const MB_CODEC_STRINGS = { avc: "avc1.640033", hevc: "hvc1.1.6.L153.B0", vp9: "vp09.00.51.08", av1: "av01.0.12M.08" };

async function pickEncoding(MB, dw, dh, fps) {
  const longSide = Math.max(dw, dh);
  const sizes = [longSide, 3840, 2560, 1920, 1280].filter((v, i, a) => v <= longSide && a.indexOf(v) === i);
  const codecs = fps > 61 ? ["hevc", "avc"] : ["avc", "hevc"];
  for (const cap of sizes) {
    const s = Math.min(1, cap / longSide, Math.sqrt(MAX_CANVAS_PIXELS / (dw * dh)));
    const w = Math.round((dw * s) / 2) * 2, h = Math.round((dh * s) / 2) * 2;
    for (const codec of codecs) {
      const perPixel = codec === "hevc" ? 0.06 : 0.09;
      const bitrate = Math.round(Math.min(IS_IOS ? 40e6 : 80e6, Math.max(6e6, w * h * fps * perPixel)));
      try {
        if (await MB.canEncodeVideo(codec, { width: w, height: h, bitrate, frameRate: fps })) {
          // ask for the device's video hardware where it has one (same quality, far faster)
          let hardware = null;
          try {
            const cfg = { codec: MB_CODEC_STRINGS[codec], width: w, height: h, bitrate, framerate: fps, hardwareAcceleration: "prefer-hardware" };
            if ((await VideoEncoder.isConfigSupported(cfg)).supported) hardware = "prefer-hardware";
          } catch { /* keep the browser's choice */ }
          return { size: { w, h }, codec, bitrate, hardware };
        }
      } catch { /* try the next option */ }
    }
  }
  throw new Error(`this device can't encode video at ${Math.round(fps)} fps`);
}

/**
 * Where the finished video is written. On phones, keeping a 100+ MB export in
 * memory (and copying it again for the share sheet) is what pushes iOS over
 * its limit, so it streams straight into the browser's private file storage
 * (OPFS) and is shared from there. Falls back to memory where OPFS writing
 * isn't available.
 */
async function exportTarget(MB, sourceMeta = []) {
  try {
    const root = await navigator.storage.getDirectory();
    const handle = await root.getFileHandle("bevgradz-export.mp4", { create: true });
    const writable = await handle.createWritable();
    return {
      target: new MB.StreamTarget(writable, { chunked: true }), onDisk: true,
      result: async () => {
        try {
          const file = await handle.getFile();
          const patch = await metadataPatch(file, sourceMeta);
          if (patch) {
            const w = await handle.createWritable({ keepExistingData: true });
            await w.write({ type: "write", position: patch.sizeAt, data: patch.size });
            await w.write({ type: "write", position: file.size, data: patch.meta });
            await w.close();
          }
        } catch (err) { console.warn("Couldn't write the export's metadata:", err); }
        return handle.getFile();
      },
    };
  } catch {
    const target = new MB.BufferTarget();
    return {
      target, onDisk: false,
      result: async () => {
        const blob = new Blob([target.buffer], { type: "video/mp4" });
        const patch = await metadataPatch(blob, sourceMeta).catch(() => null);
        if (!patch) return blob;
        new Uint8Array(target.buffer).set(patch.size, patch.sizeAt);
        return new Blob([target.buffer, patch.meta], { type: "video/mp4" });
      },
    };
  }
}

/** Top-level boxes of an MP4/MOV file: [{ type, pos, size, big }]. */
async function topBoxes(blob) {
  const out = [];
  let pos = 0;
  while (pos + 8 <= blob.size) {
    const v = new DataView(await blob.slice(pos, pos + 16).arrayBuffer());
    let size = v.getUint32(0);
    const type = String.fromCharCode(v.getUint8(4), v.getUint8(5), v.getUint8(6), v.getUint8(7));
    const big = size === 1;
    if (big) size = Number(v.getBigUint64(8));
    if (size === 0) size = blob.size - pos;
    if (size < 8) break;
    out.push({ type, pos, size, big });
    pos += size;
  }
  return out;
}

const INTENT_KEY = "com.apple.quicktime.full-frame-rate-playback-intent";

/**
 * The QuickTime metadata the camera wrote (moov/meta with "mdta" keys):
 * model, make, date, location and so on. Ray-Ban Meta glasses mark their
 * clips here (model "Ray-Ban Meta Smart Glasses 2", comment
 * "app=Meta AI&device=…"), which is how Instagram shows "Made with Ray-Ban
 * Meta". Returns [{ key, data }] where data is the payload of each value's
 * "data" atom (type, locale, value), copied byte for byte.
 */
async function readQuickTimeMeta(file) {
  const moov = (await topBoxes(file)).find((b) => b.type === "moov");
  if (!moov || moov.size > 64e6) return [];
  const m = new Uint8Array(await file.slice(moov.pos, moov.pos + moov.size).arrayBuffer());
  const dv = new DataView(m.buffer);
  const type = (at) => String.fromCharCode(m[at + 4], m[at + 5], m[at + 6], m[at + 7]);
  const dec = new TextDecoder();
  // meta sits in moov (iPhone, Ray-Ban Meta) or in moov/udta (ffmpeg and others)
  const findChild = (from, to, want) => {
    for (let pos = from; pos + 8 <= to;) {
      const size = dv.getUint32(pos);
      if (size < 8) break;
      if (type(pos) === want) return { pos, size };
      pos += size;
    }
    return null;
  };
  const moovBody = moov.big ? 16 : 8;
  let meta = findChild(moovBody, m.length, "meta");
  if (!meta) {
    const udta = findChild(moovBody, m.length, "udta");
    if (udta) meta = findChild(udta.pos + 8, udta.pos + udta.size, "meta");
  }
  if (!meta) return [];
  // QuickTime's meta has no version field; ISO's does (4 extra bytes)
  let p = meta.pos + 8;
  if (type(p) !== "hdlr") p += 4;
  const end = meta.pos + meta.size;
  let keys = [];
  const items = [];
  while (p + 8 <= end) {
    const size = dv.getUint32(p), t = type(p);
    if (size < 8) break;
    if (t === "keys") {
      const count = dv.getUint32(p + 12);
      let q = p + 16;
      keys = [];
      for (let i = 0; i < count && q + 8 <= p + size; i++) {
        const ks = dv.getUint32(q);
        keys.push(dec.decode(m.subarray(q + 8, q + ks)));
        q += ks;
      }
    } else if (t === "ilst") {
      let q = p + 8;
      while (q + 8 <= p + size) {
        const is = dv.getUint32(q), index = dv.getUint32(q + 4);
        if (is < 8) break;
        // first "data" atom of the item
        if (q + 16 <= q + is && type(q + 8) === "data") {
          const ds = dv.getUint32(q + 8);
          items.push({ index, data: m.slice(q + 16, q + 8 + ds) });
        }
        q += is;
      }
    }
    p += size;
  }
  return items.filter((it) => keys[it.index - 1]).map((it) => ({ key: keys[it.index - 1], data: it.data }));
}

/** Text value of a metadata item (type 1 = UTF-8), or "". */
const metaText = (item) => (item && new DataView(item.data.buffer, item.data.byteOffset).getUint32(0) === 1 ? new TextDecoder().decode(item.data.subarray(8)) : "");

/**
 * Builds the metadata box for an export and where to put it. Two jobs:
 *  - keep the source camera's tags (Ray-Ban Meta, iPhone model, date, place),
 *    so an edited clip is still recognised, e.g. "Made with Ray-Ban Meta";
 *  - mark it for real-time playback: iPhone Photos and QuickTime play any
 *    video of 85 fps or more as slow motion unless
 *    com.apple.quicktime.full-frame-rate-playback-intent = 1.
 * Written as the iPhone writes it: a QuickTime "mdta" meta box appended as the
 * last child of moov (which ends the file, as the export doesn't use fast
 * start). Returns the new moov size field and where it goes, plus the box, or
 * null if the layout isn't as expected.
 */
async function metadataPatch(blob, sourceMeta = []) {
  const moov = (await topBoxes(blob)).find((b) => b.type === "moov");
  if (!moov || moov.pos + moov.size !== blob.size) return null;

  const enc = new TextEncoder();
  const box = (type, ...parts) => {
    const body = parts.flatMap((p) => [...p]);
    const out = new Uint8Array(8 + body.length);
    new DataView(out.buffer).setUint32(0, out.length);
    out.set(enc.encode(type), 4);
    out.set(body, 8);
    return out;
  };
  const u32 = (n) => { const b = new Uint8Array(4); new DataView(b.buffer).setUint32(0, n); return b; };
  // the intent value: type 21 (big-endian signed integer), locale 0, 8-byte value 1
  const intent = new Uint8Array([...u32(21), ...u32(0), ...u32(0), ...u32(1)]);
  const entries = [...sourceMeta.filter((e) => e.key !== INTENT_KEY), { key: INTENT_KEY, data: intent }];
  const meta = box("meta",
    box("hdlr", u32(0), u32(0), enc.encode("mdta"), new Uint8Array(14)),
    box("keys", u32(0), u32(entries.length), ...entries.map((e) => box("mdta", enc.encode(e.key)))),
    box("ilst", ...entries.map((e, i) => {
      const data = box("data", e.data);
      return [...u32(8 + data.length), ...u32(i + 1), ...data];
    })));

  const sizeField = new Uint8Array(moov.big ? 8 : 4);
  const dv = new DataView(sizeField.buffer);
  if (moov.big) dv.setBigUint64(0, BigInt(moov.size + meta.length));
  else if (moov.size + meta.length < 2 ** 32) dv.setUint32(0, moov.size + meta.length);
  else return null;
  return { sizeAt: moov.pos + (moov.big ? 8 : 0), size: sizeField, meta };
}

/** Frees the preview player's own decoder while exporting; returns a restore function. */
function suspendPreview() {
  const url = video.src, time = video.currentTime;
  video.pause();
  video.removeAttribute("src");
  video.load();
  return async () => {
    if (!url) return;
    try {
      await primeVideo(url);
      video.currentTime = time;
      await Promise.race([once(video, "seeked"), timeout(3000)]);
      uploadVideoPreview();
      requestDraw();
    } catch { /* the preview reloads on the next pick */ }
  };
}

/** Keeps the screen on during a long export (a locked phone suspends the page). */
async function keepAwake() {
  try { return await navigator.wakeLock?.request("screen"); } catch { return null; }
}

/** First audio track with a codec that can be copied into an MP4 (skips Apple spatial audio). */
async function pickAudioTrack(input) {
  const tracks = await input.getAudioTracks();
  const usable = tracks.filter((t) => t.codec && ["aac", "opus", "mp3", "ac3", "eac3", "flac", "alac"].includes(t.codec));
  return usable.find((t) => t.codec === "aac") ?? usable[0] ?? null;
}

/** Real frame rate of a video track, measured from its frames. */
async function measureFps(track) {
  const stats = await track.computePacketStats(600);
  return stats.averagePacketRate > 0 ? stats.averagePacketRate : null;
}

// Export "flight recorder": if iOS kills the tab mid-export (out of memory),
// the next launch can say exactly where it stopped, so the cause can be fixed.
const TRACE_KEY = "bevgradz.exportTrace";
function trace(data) {
  try { localStorage.setItem(TRACE_KEY, JSON.stringify({ ...JSON.parse(localStorage.getItem(TRACE_KEY) || "{}"), ...data, at: Date.now() })); } catch { /* storage unavailable */ }
}
function clearTrace() { try { localStorage.removeItem(TRACE_KEY); } catch { /* ignore */ } }

async function exportVideoExact() {
  if (!("VideoEncoder" in window)) throw new Error("WebCodecs not available");
  const MB = await loadMediabunny();
  const input = new MB.Input({ formats: MB.ALL_FORMATS, source: new MB.BlobSource(state.source.file) });
  const track = await input.getPrimaryVideoTrack();
  if (!track || !(await track.canDecode())) throw new Error("Video track can't be decoded here");
  // iPhones record spatial audio (APAC, which nothing outside Apple can decode
  // or put in an MP4) as the primary track, next to a normal AAC stereo track.
  // Use the first audio track whose codec can actually be carried over.
  const audioTrack = await pickAudioTrack(input);
  const duration = (await input.computeDuration()) || video.duration || 1;
  const srcFps = (await measureFps(track)) || state.source.fps || 30;
  state.source.fps = srcFps;
  showDims();
  clearTrace();
  trace({ stage: "starting", source: `${track.displayWidth}x${track.displayHeight}`, sourceCodec: track.codec, sourceFps: state.source.fps,
    duration: +duration.toFixed(1), fileMB: +(state.source.file.size / 1e6).toFixed(1), engine: "frame-exact", device: navigator.userAgent });

  // Optional frame-rate boost: new in-between frames from motion interpolation.
  const target = +$("fpsTarget").value || 0;
  const boost = target > srcFps * 1.05 ? target : 0;
  const outFps = boost || srcFps;

  // Output at the display orientation, sized to what phone encoders handle:
  // above 60 fps that's 1080p (H.264/HEVC levels top out at 4K60), and the
  // bitrate scales with pixels × frame rate like a camera's.
  const { size, codec, bitrate, hardware } = await pickEncoding(MB, track.displayWidth, track.displayHeight, outFps);
  trace({ stage: "encoder ready", mode: boost ? `smooth ${boost}` : "original", output: `${size.w}x${size.h}@${Math.round(outFps)}`, codec, mbps: Math.round(bitrate / 1e6) });
  const { c, r } = exportRenderer(size);
  syncOverlay(r, c.width, c.height, document.createElement("canvas"));

  const job = { cancelled: false };
  state.exporting = job;
  let interp = null;
  if (boost) {
    try { interp = new FrameInterpolator(size.w, size.h); } catch (err) { console.warn("Interpolation unavailable, repeating frames:", err); }
  }
  startProgress(boost
    ? `Creating smooth ${boost} fps video — keep this screen open`
    : `Grading ${state.source.fps ? Math.round(state.source.fps) + " fps " : ""}video — keep this screen open`);

  // Strictly pull-based pipeline, so memory stays flat however slow the work
  // per frame is: a frame is decoded only after the previous one has been
  // graded and handed to the encoder, and every add() waits for the encoder.
  // (The all-in-one conversion decoded ahead of a slow Smooth export, and the
  // queued 3K/4K frames ran iOS Safari out of memory.)
  const restorePreview = suspendPreview();
  const wakeLock = await keepAwake();
  // the camera's own tags (e.g. Ray-Ban Meta) travel into the export
  const sourceMeta = await readQuickTimeMeta(state.source.file).catch(() => []);
  const sink = await exportTarget(MB, sourceMeta);
  trace({ outputOnDisk: sink.onDisk });
  const output = new MB.Output({ format: new MB.Mp4OutputFormat({ fastStart: false }), target: sink.target });
  const videoOut = new MB.CanvasSource(c, { codec, bitrate, keyFrameInterval: 2, ...(hardware ? { hardwareAcceleration: hardware } : {}) });
  output.addVideoTrack(videoOut, { frameRate: outFps });

  // The soundtrack is copied packet for packet, never re-encoded.
  let audioOut = null, audioPackets = null, audioConfig = null, pendingAudio = null, firstAudio = true;
  if (audioTrack) {
    try {
      audioConfig = await audioTrack.getDecoderConfig();
      if (audioTrack.codec && audioConfig) {
        audioOut = new MB.EncodedAudioPacketSource(audioTrack.codec);
        output.addAudioTrack(audioOut);
        audioPackets = new MB.EncodedPacketSink(audioTrack).packets()[Symbol.asyncIterator]();
      }
    } catch (err) {
      console.warn("Audio could not be copied:", err);
      audioOut = null;
    }
  }
  // Feed audio up to the video's current time, so the muxer can interleave
  // instead of holding a whole track in memory.
  async function feedAudio(until) {
    if (!audioOut) return;
    for (;;) {
      if (!pendingAudio) {
        const next = await audioPackets.next();
        if (next.done) { audioOut = null; return; }
        pendingAudio = next.value;
      }
      if (pendingAudio.timestamp > until) return;
      await audioOut.add(pendingAudio, firstAudio ? { decoderConfig: audioConfig } : undefined);
      firstAudio = false;
      pendingAudio = null;
    }
  }

  await output.start();
  const opts = shaderOpts();
  const frames = new MB.CanvasSink(track, { width: size.w, height: size.h, fit: "fill", poolSize: 2 });
  // Frames are drawn 1:1, so the mip chain and blur layers are only needed
  // when the look uses clarity, dehaze, glow, rays or halation.
  const spatial = !!(opts.clarity || opts.dehaze || opts.glow || opts.rays || opts.halation);
  // where the time goes, for the trace and the finished-export note
  const timing = { grade: 0, encode: 0, frames: 0, start: performance.now() };
  const emit = async (img, t, d) => {
    let t0 = performance.now();
    r.setSource(img, size.w, size.h, { spatial });
    r.render({ ...opts, seed: t % 1 });
    timing.grade += performance.now() - t0;
    t0 = performance.now();
    await videoOut.add(t, d);
    timing.encode += performance.now() - t0;
    timing.frames++;
  };
  const abort = () => { const e = new Error("Cancelled"); e.name = "AbortError"; return e; };
  $("cancelExport").onclick = () => { job.cancelled = true; };

  let prevTs = null, nextT = 0, traced = 0;
  trace({ stage: "decoding first frame" });
  try {
    for await (const frame of frames.canvases()) {
      if (job.cancelled) throw abort();
      const ts = frame.timestamp;
      if (!boost) {
        await emit(frame.canvas, ts, frame.duration);
      } else {
        // Emit every output frame on the boosted grid between the previous
        // source frame and this one, each interpolated at its exact instant.
        if (interp) interp.push(frame.canvas);
        if (prevTs === null) nextT = ts;
        const step = 1 / boost;
        while (nextT <= ts + 1e-6) {
          if (job.cancelled) throw abort();
          const t = prevTs === null || ts === prevTs ? 1 : (nextT - prevTs) / (ts - prevTs);
          await emit(interp ? interp.render(Math.min(1, Math.max(0, t))) : frame.canvas, nextT, step);
          nextT += step;
        }
        prevTs = ts;
      }
      await feedAudio(ts + 0.5);
      const pct = Math.min(99, (ts / duration) * 100);
      $("progressFill").style.width = `${pct}%`;
      if (++traced % 15 === 0) trace({ stage: "encoding", percent: Math.round(pct), atSecond: +ts.toFixed(1) });
    }
    await feedAudio(Infinity);
    trace({ stage: "writing file" });
    await output.finalize();
    clearTrace();
    const secs = (performance.now() - timing.start) / 1000;
    lastExportNote = `Took ${secs.toFixed(0)} s for ${timing.frames} frames (${(timing.frames / secs).toFixed(0)} fps): `
      + `grading ${Math.round((timing.grade / 1000 / secs) * 100)}%, encoding ${Math.round((timing.encode / 1000 / secs) * 100)}%, reading the clip the rest.`;
    console.info("BevGradz export:", lastExportNote, { codec, hardware, size });
  } catch (err) {
    clearTrace();
    try { await output.cancel(); } catch { /* already closed */ }
    throw job.cancelled ? abort() : err;
  } finally {
    r.gl.getExtension("WEBGL_lose_context")?.loseContext();
    interp?.dispose();
    wakeLock?.release?.().catch(() => {});
    endProgress();
    restorePreview();
  }
  const file = await sink.result();
  deliver(file.type ? file : new Blob([file], { type: "video/mp4" }), `${baseName()}-bevgradz${boost ? `-${boost}fps` : ""}.mp4`);
}

async function exportVideoRealtime() {
  trace({ stage: "real-time capture", engine: "realtime", webcodecs: "VideoEncoder" in window, source: `${state.source.width}x${state.source.height}`, sourceFps: state.source.fps, device: navigator.userAgent });
  // Audio graph first, synchronously inside the tap (iOS gesture rule).
  const { rec } = ensureAudioGraph();
  const { c, r } = exportRenderer();
  syncOverlay(r, c.width, c.height, document.createElement("canvas"));
  const { mime, ext } = pickVideoMime();
  // Exact frame-by-frame capture where supported; otherwise a stream at the
  // clip's own frame rate (never a fixed 30 fps).
  let stream = c.captureStream(0);
  let track = stream.getVideoTracks()[0];
  if (typeof track.requestFrame !== "function") {
    stream = c.captureStream(Math.round(state.source.fps || 60));
    track = stream.getVideoTracks()[0];
  }
  for (const t of rec.stream.getAudioTracks()) stream.addTrack(t);

  const pixels = c.width * c.height;
  const recorder = new MediaRecorder(stream, {
    mimeType: mime || undefined,
    // generous bitrate so compression doesn't eat the detail we preserved
    videoBitsPerSecond: Math.round(Math.min(80e6, Math.max(12e6, pixels * 12))),
    audioBitsPerSecond: 192_000,
  });
  const chunks = [];
  recorder.ondataavailable = (e) => e.data.size && chunks.push(e.data);
  const stopped = new Promise((res) => (recorder.onstop = res));

  const job = { cancelled: false };
  state.exporting = job;
  startProgress("Exporting video — keep this tab visible");
  const cancelled = new Promise((res) => {
    $("cancelExport").onclick = () => { job.cancelled = true; video.pause(); res(); };
  });

  video.pause();
  video.loop = false;
  video.muted = false;
  video.currentTime = 0;

  const opts = shaderOpts();
  const onFrame = () => {
    if (state.exporting !== job || job.cancelled) return;
    r.setSource(video, video.videoWidth, video.videoHeight);
    r.render({ ...opts, seed: video.currentTime % 1 });
    track.requestFrame?.();
    $("progressFill").style.width = `${(video.currentTime / video.duration) * 100}%`;
    onNextFrame(onFrame);
  };
  onNextFrame(onFrame);
  recorder.start(1000);
  await video.play();
  await Promise.race([new Promise((res) => video.addEventListener("ended", res, { once: true })), cancelled]);
  if (recorder.state !== "inactive") recorder.stop();
  await stopped;
  r.gl.getExtension("WEBGL_lose_context")?.loseContext();
  endProgress();
  clearTrace();
  if (!job.cancelled) deliver(new Blob(chunks, { type: mime || "video/webm" }), `${baseName()}-bevgradz.${ext}`);
}

syncAll();

// After a crash, say what the last export was doing and offer the details.
try {
  const last = JSON.parse(localStorage.getItem(TRACE_KEY) || "null");
  if (last && Date.now() - last.at < 3 * 24 * 3600 * 1000) {
    const where = last.stage === "encoding" ? `at ${last.percent}%` : `while ${last.stage}`;
    $("crashHint").textContent = `Your last export (${last.mode ?? "video"}, ${last.source ?? ""} ${last.sourceCodec ?? ""}) stopped ${where}. iPhone closed BevGradz, most likely because it ran out of memory. Tap Copy details and send them, so this can be fixed.`;
    $("crashCopy").onclick = async (e) => {
      e.preventDefault();
      const text = `BevGradz export report: ${JSON.stringify(last)}`;
      try { await navigator.clipboard.writeText(text); $("crashCopy").textContent = "Copied"; } catch { prompt("Copy this:", text); }
    };
    $("crashDialog").addEventListener("close", clearTrace, { once: true });
    $("crashDialog").showModal();
  }
} catch { /* no storage */ }
