/* Pahunch: travel times to hospitals in Nepal, drawn on H3 hexagons with deck.gl. */
(() => {
"use strict";

const STOPS = [10, 15, 20, 30, 45, 60, 90, 120, 180, 240, 300];
const TYPES = {gov: "Government", private: "Private", community: "Community", ngo: "NGO or mission", unknown: "Owner not recorded"};
const TYPE_SHORT = TYPES;
const OFF_BY_DEFAULT = new Set();
const CELL_KM2 = {5: 252.9, 6: 36.13, 7: 5.161};
// "none" is red; counts use one blue ramp, light to dark
const BINS = [
  {lo: 0, hi: 0, label: "None", hex: "#c92a2a"},
  {lo: 1, hi: 1, label: "1", hex: "#b6d5f8"},
  {lo: 2, hi: 3, label: "2–3", hex: "#84b9f3"},
  {lo: 4, hi: 7, label: "4–7", hex: "#519ced"},
  {lo: 8, hi: 15, label: "8–15", hex: "#257de0"},
  {lo: 16, hi: 31, label: "16–31", hex: "#1b64be"},
  {lo: 32, hi: 1e9, label: "32+", hex: "#0e3d7e"},
];
const LOST = {label: "Lost coverage", hex: "#e67700"};
const AREA = {label: "This hospital's area", hex: "#7048e8"};
const rgb = h => [1, 3, 5].map(i => parseInt(h.slice(i, i + 2), 16));
BINS.forEach(b => b.rgb = rgb(b.hex));
const LOST_RGB = rgb(LOST.hex), AREA_RGB = rgb(AREA.hex);

const $ = id => document.getElementById(id);
const esc = s => String(s ?? "").replace(/[&<>"]/g, c => ({"&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;"}[c]));
const fmtT = m => m < 60 ? `${m} min` : (m % 60 ? `${Math.floor(m / 60)} h ${m % 60} min` : `${m / 60} hour${m > 60 ? "s" : ""}`);
const fmtKm2 = k => k >= 1000 ? `${Math.round(k / 100) / 10}k km²` : `${Math.round(k)} km²`;

// ------------------------------------------------------------------ state
const S = {
  t: 60, types: new Set(Object.keys(TYPES).filter(k => !OFF_BY_DEFAULT.has(k))), erOnly: false,
  closed: new Set(), sel: -1, place: null, version: 0,
  view: {longitude: 84.1, latitude: 28.3, zoom: 6.1, pitch: 0, bearing: 0},
};
let H = [], byId = new Map(), META = null, DISTRICTS = null;
let active = new Uint8Array(0), activeBase = new Uint8Array(0);
const layers = new Map();   // key "ME-fine" -> layer data
const loading = new Set();

// ------------------------------------------------------------------ data
async function getJSON(url) {
  const r = await fetch(url, {cache: "no-cache"});
  if (!r.ok) throw new Error(url + " " + r.status);
  return r.json();
}

function setActive() {
  active = new Uint8Array(H.length); activeBase = new Uint8Array(H.length);
  H.forEach((h, i) => {
    const ok = S.types.has(h.type);
    activeBase[i] = ok ? 1 : 0;
    active[i] = ok && !S.closed.has(h.id) ? 1 : 0;
  });
}

function ingest(key, j) {
  if (j.counts) {               // overview layer: counts per threshold, no hospital detail
    layers.set(key, {key, kind: "overview", res: j.res, cells: j.cells, ov: j.counts, index: new Map(j.cells.map((c, i) => [c, i]))});
    return;
  }
  const n = j.cells.length;
  let total = 0; for (const p of j.pairs) total += p.length / 2;
  const off = new Uint32Array(n + 1), h = new Int32Array(total), m = new Uint16Array(total);
  const local = j.hosp.map(id => byId.has(id) ? byId.get(id) : -1);
  let k = 0;
  j.pairs.forEach((p, i) => {
    off[i] = k;
    for (let q = 0; q < p.length; q += 2) { h[k] = local[p[q]]; m[k] = p[q + 1]; k++; }
  });
  off[n] = k;
  const L = {key, kind: j.res === 7 ? "fine" : "coarse", res: j.res, max: j.max, cells: j.cells, dist: j.dist, off, h, m,
    counts: new Uint16Array(n), base: new Uint16Array(n), index: new Map(j.cells.map((c, i) => [c, i]))};
  recount(L);
  layers.set(key, L);
}

function recount(L) {
  if (L.kind === "overview") return;
  const {off, h, m, counts, base} = L, t = S.t;
  for (let i = 0; i < counts.length; i++) {
    let c = 0, b = 0;
    for (let k = off[i]; k < off[i + 1]; k++) {
      if (m[k] <= t && h[k] >= 0) { c += active[h[k]]; b += activeBase[h[k]]; }
    }
    counts[i] = c; base[i] = b;
  }
}

function recountAll() {
  setActive();
  for (const L of layers.values()) recount(L);
  S.version++;
}

// fine hexagons up to 2 hours, coarse beyond
function wantKind() { return S.t <= 120 ? "fine" : "coarse"; }
function statesInView() { return META ? ["NP"] : []; }

async function ensureLoaded() {
  const kind = wantKind();
  const need = statesInView().map(st => `${st}-${kind}`).filter(k => !layers.has(k) && !loading.has(k));
  if (!need.length) return;
  need.forEach(k => loading.add(k));
  status("Loading drive times…");
  await Promise.all(need.map(async k => {
    try { ingest(k, await getJSON(`data/${k}.json`)); }
    catch (e) { console.warn(e); }
    loading.delete(k);
  }));
  status();
  S.version++;
  render(); renderDetails(); renderDistricts();
}

function shownLayers() {
  const kind = wantKind(), want = new Set(statesInView().map(st => `${st}-${kind}`));
  const out = [...layers.values()].filter(L => want.has(L.key));
  // while a finer layer loads, keep showing what we have
  if (!out.length) return [...layers.values()].filter(L => L.kind === (kind === "fine" ? "coarse" : "fine"));
  return out;
}

// ------------------------------------------------------------------ colours
function binFor(c) { return BINS.find(b => c >= b.lo && c <= b.hi); }
const T_INDEX = () => STOPS.indexOf(S.t);

function cellColor(L, i) {
  if (S.sel >= 0) {
    for (let k = L.off[i]; k < L.off[i + 1]; k++) {
      if (L.h[k] === S.sel) return L.m[k] <= S.t ? [...AREA_RGB, 170] : [0, 0, 0, 0];
    }
    return [0, 0, 0, 0];
  }
  if (S.closed.size && L.counts[i] === 0 && L.base[i] > 0) return [...LOST_RGB, 200];
  return [...binFor(L.counts[i]).rgb, 150];
}

// ------------------------------------------------------------------ map
const map = $("map");
// Esri light grey canvas: free to use with attribution, no API key
const TILE = "https://server.arcgisonline.com/ArcGIS/rest/services/Canvas/{style}/MapServer/tile/{z}/{y}/{x}";
function tiles(id, style) {
  return new deck.TileLayer({
    id, data: TILE.replace("{style}", style), minZoom: 0, maxZoom: 16, tileSize: 256,
    renderSubLayers: p => {
      const [[w, s], [e, n]] = p.tile.boundingBox;
      return new deck.BitmapLayer(p, {data: null, image: p.data, bounds: [w, s, e, n]});
    },
  });
}

const deckgl = new deck.Deck({
  parent: map, controller: true, initialViewState: S.view,
  onViewStateChange: ({viewState}) => { S.view = viewState; scheduleView(); return viewState; },
  onClick: onMapClick,
  getTooltip: tooltip,
  getCursor: ({isHovering}) => isHovering ? "pointer" : "grab",
});

let viewTimer = 0;
function scheduleView() {
  clearTimeout(viewTimer);
  viewTimer = setTimeout(() => { ensureLoaded(); render(); writeHash(); }, 150);
}

function render() {
  const hexes = shownLayers().map(L => new deck.H3HexagonLayer({
    id: "hex-" + L.key, data: L.cells, getHexagon: d => d, getFillColor: (d, {index}) => cellColor(L, index),
    stroked: false, filled: true, extruded: false, pickable: true, highPrecision: "auto",
    updateTriggers: {getFillColor: [S.version, S.t, S.sel]},
  }));
  const zoomOK = true;
  const hosp = new deck.ScatterplotLayer({
    id: "hosp", data: H, visible: zoomOK, pickable: true, stroked: true,
    getPosition: d => [d.lon, d.lat],
    getRadius: (d, {index}) => index === S.sel ? 2500 : 900, radiusUnits: "meters", radiusMinPixels: 2, radiusMaxPixels: 8,
    getFillColor: (d, {index}) => index === S.sel ? [112, 72, 232] : S.closed.has(d.id) ? [255, 255, 255] : active[index] ? [21, 32, 43] : [170, 178, 189],
    getLineColor: d => S.closed.has(d.id) ? [201, 42, 42] : [255, 255, 255],
    getLineWidth: d => S.closed.has(d.id) ? 2.5 : 1.5, lineWidthUnits: "pixels",
    updateTriggers: {getFillColor: [S.version, S.sel], getRadius: S.sel, getLineColor: S.version, getLineWidth: S.version},
  });
  const selDot = new deck.ScatterplotLayer({
    id: "sel", data: S.sel >= 0 ? [H[S.sel]] : [], getPosition: d => [d.lon, d.lat], getRadius: 9, radiusUnits: "pixels",
    getFillColor: [112, 72, 232], stroked: true, getLineColor: [255, 255, 255], getLineWidth: 2, lineWidthUnits: "pixels",
  });
  const pin = new deck.ScatterplotLayer({
    id: "pin", data: S.place ? [S.place] : [], getPosition: d => [d.lon, d.lat], getRadius: 8, radiusUnits: "pixels",
    getFillColor: [255, 176, 0], stroked: true, getLineColor: [21, 32, 43], getLineWidth: 2, lineWidthUnits: "pixels",
  });
  const districts = new deck.GeoJsonLayer({id: "districts", data: DISTRICTS || [], stroked: true, filled: false,
    getLineColor: [60, 70, 80, 110], lineWidthUnits: "pixels", getLineWidth: 1});
  deckgl.setProps({layers: [tiles("base", "World_Light_Gray_Base"), ...hexes, districts, tiles("labels", "World_Light_Gray_Reference"), hosp, selDot, pin]});
}

function lookup(lat, lon) {
  for (const L of shownLayers()) {
    const c = h3.latLngToCell(lat, lon, L.res), i = L.index.get(c);
    if (i !== undefined) return {L, i};
  }
  return null;
}

function tooltip({layer, index, object}) {
  if (!layer || index < 0) return null;
  if (layer.id === "hosp") return {text: `${object.name}${object.name_ne ? "\n" + object.name_ne : ""}\n${TYPES[object.type] || ""}, ${object.district}`};
  if (layer.id.startsWith("hex-")) {
    const L = layers.get(layer.id.slice(4)); if (!L) return null;
    if (S.sel >= 0) return {text: `${H[S.sel].name}`};
    return {text: `${L.counts[index]} hospital${L.counts[index] === 1 ? "" : "s"} within ${fmtT(S.t)}`};
  }
  return null;
}

function onMapClick(info) {
  if (info.layer && info.layer.id === "hosp") { selectHospital(info.index); return; }
  if (!info.coordinate) return;
  const [lon, lat] = info.coordinate;
  S.place = {lat, lon};
  render(); renderDetails(); openDrawer();
}

function flyTo(longitude, latitude, zoom) {
  S.view = {...S.view, longitude, latitude, zoom};
  deckgl.setProps({initialViewState: {...S.view, transitionDuration: 900, transitionInterpolator: new deck.FlyToInterpolator()}});
  scheduleView();
}

// ------------------------------------------------------------------ panel
function renderLegend() {
  const items = S.sel >= 0
    ? [{...AREA, label: `Within ${fmtT(S.t)}`}]
    : [...BINS, ...(S.closed.size ? [LOST] : [])];
  $("legend-title").textContent = S.sel >= 0 ? `${H[S.sel].name}: its service area` : `Hospitals within ${fmtT(S.t)} of each spot`;
  $("legend").innerHTML = items.map(b => `<li><i style="background:${b.hex}"></i>${esc(b.label)}</li>`).join("");
}

function hospitalRow(i, mins) {
  const h = H[i];
  return `<li data-h="${i}"><span>${esc(h.name)}${h.er ? '<span class="tag er">ER</span>' : ""}
    <span class="sub">${esc(h.district)} · ${esc(TYPE_SHORT[h.type] || "")}</span></span>
    <span class="min">${mins} min</span></li>`;
}

function renderDetails() {
  renderLegend();
  const box = $("details");
  if (S.sel >= 0) return renderHospital(box);
  if (!S.place) {
    box.innerHTML = `<p class="muted">The list of hospitals that reach that spot appears here. Click a hospital dot to see its own service area.</p>`;
    return;
  }
  const hit = lookup(S.place.lat, S.place.lon);
  if (!hit) {
    box.innerHTML = META
      ? `<p class="muted">This spot is outside Nepal, or more than a 5 hour walk from the nearest road.</p>`
      : `<p class="muted">The map is still being built. Check back soon.</p>`;
    return;
  }
  const {L, i} = hit;
  const list = [];
  let nearest = null;
  for (let k = L.off[i]; k < L.off[i + 1]; k++) {
    const hi = L.h[k]; if (hi < 0 || !active[hi]) continue;
    if (nearest === null || L.m[k] < nearest) nearest = L.m[k];
    if (L.m[k] <= S.t) list.push([hi, L.m[k]]);
  }
  list.sort((a, b) => a[1] - b[1]);
  const head = list.length
    ? `<div class="big">${list.length} hospital${list.length === 1 ? "" : "s"}</div><p class="muted">within ${fmtT(S.t)} of this spot</p>`
    : `<div class="big" style="color:var(--red)">No hospital</div><p class="muted">within ${fmtT(S.t)}. ${nearest !== null ? `The nearest is ${fmtT(nearest)} away.` : `None within ${fmtT(L.max)}.`}</p>`;
  box.innerHTML = head + (list.length ? `<ul class="hlist">${list.slice(0, 200).map(([hi, m]) => hospitalRow(hi, m)).join("")}</ul>` : "");
  box.querySelectorAll("li[data-h]").forEach(li => li.onclick = () => selectHospital(+li.dataset.h));
}

function hospitalArea(i) {
  let n = 0, km2 = 0;
  for (const L of shownLayers()) {
    for (let c = 0; c < L.cells.length; c++)
      for (let k = L.off[c]; k < L.off[c + 1]; k++) if (L.h[k] === i && L.m[k] <= S.t) { n++; km2 += CELL_KM2[L.res]; }
  }
  return {n, km2};
}

function renderHospital(box) {
  const h = H[S.sel], a = hospitalArea(S.sel), closed = S.closed.has(h.id);
  box.innerHTML = `<h2>${esc(h.name)}</h2>
    ${h.name_ne ? `<p class="muted">${esc(h.name_ne)}</p>` : ""}
    <p class="muted">${esc(h.district)} district · ${esc(TYPES[h.type] || "")}${h.beds ? ` · ${esc(h.beds)} beds` : ""}${h.er ? " · emergency" : ""}</p>
    <p class="muted"><a href="https://www.openstreetmap.org/${{n: "node", w: "way", r: "relation"}[h.id[0]] || "node"}/${esc(h.id.slice(1))}" target="_blank" rel="noopener">See or fix it on OpenStreetMap</a></p>
    <p>About <strong>${fmtKm2(a.km2)}</strong> of mapped land is within ${fmtT(S.t)} of this hospital${a.n ? "" : " (zoom in or load more of the map)"}.</p>
    <button class="btn danger" id="toggle-close">${closed ? "Reopen it" : "What if it closed?"}</button><button class="btn" id="back">Back to all hospitals</button>`;
  $("toggle-close").onclick = () => toggleClosed(h.id);
  $("back").onclick = () => selectHospital(-1);
}

function renderWhatIf() {
  const box = $("whatif-box");
  box.hidden = !S.closed.size;
  if (!S.closed.size) return;
  let lost = 0, km2 = 0;
  for (const L of shownLayers()) {
    for (let i = 0; i < L.counts.length; i++) if (L.counts[i] === 0 && L.base[i] > 0) { lost++; km2 += CELL_KM2[L.res]; }
  }
  const names = [...S.closed].map(id => byId.get(id)).filter(i => i !== undefined);
  $("whatif").innerHTML = `<p>With ${names.length} hospital${names.length === 1 ? "" : "s"} closed, <strong>${fmtKm2(km2)}</strong> of the area on screen would have no hospital within ${fmtT(S.t)} (shown in orange).</p>
    <ul class="hlist">${names.map(i => `<li data-h="${i}"><span>${esc(H[i].name)}<span class="sub">${esc(H[i].district)}</span></span><button class="btn min" data-open="${esc(H[i].id)}">Reopen</button></li>`).join("")}</ul>`;
  $("whatif").querySelectorAll("[data-open]").forEach(b => b.onclick = e => { e.stopPropagation(); toggleClosed(b.dataset.open); });
}

function renderProgress() {
  $("progress").innerHTML = META
    ? `<strong>${H.length.toLocaleString()} hospitals</strong> from OpenStreetMap, data as of ${esc(META.built)}. Refreshed every 3 months. Missing a hospital? <a href="https://www.openstreetmap.org/" target="_blank" rel="noopener">Add it to OpenStreetMap</a> and it appears at the next refresh.`
    : `<strong>The map is being built.</strong> Check back in about an hour.`;
}

function renderDistricts() {
  const L = layers.get(`NP-${wantKind()}`), box = $("districts");
  if (!L || !META) { box.innerHTML = ""; return; }
  const n = META.districts.length, tot = new Float64Array(n), ok = new Float64Array(n);
  for (let i = 0; i < L.cells.length; i++) { tot[L.dist[i]]++; if (L.counts[i] > 0) ok[L.dist[i]]++; }
  const rows = META.districts.map((d, k) => ({d, k, p: tot[k] ? ok[k] / tot[k] : 1})).filter(r => tot[r.k]);
  rows.sort((a, b) => a.p - b.p || a.d.localeCompare(b.d));
  const all = rows.reduce((a, r) => a + ok[r.k], 0) / rows.reduce((a, r) => a + tot[r.k], 0);
  box.innerHTML = `<p class="muted">Nepal-wide, <strong>${Math.round(100 * all)}%</strong> of the mapped land has a hospital within ${fmtT(S.t)}. Lowest first:</p>
    <ol class="dlist">${rows.map(r => `<li data-k="${r.k}"><span>${esc(r.d)}</span><span class="pbar"><i style="width:${(100 * r.p).toFixed(0)}%"></i></span><b>${Math.round(100 * r.p)}%</b></li>`).join("")}</ol>`;
  box.querySelectorAll("li[data-k]").forEach(li => li.onclick = () => {
    const k = +li.dataset.k; let la = 0, lo = 0, c = 0;
    for (let i = 0; i < L.cells.length; i++) if (L.dist[i] === k) { const [a, b] = h3.cellToLatLng(L.cells[i]); la += a; lo += b; c++; }
    if (c) flyTo(lo / c, la / c, 8.6);
  });
}

function renderTypes() {
  const counts = {};
  H.forEach(h => counts[h.type] = (counts[h.type] || 0) + 1);
  $("types").innerHTML = Object.entries(TYPES).filter(([k]) => counts[k])
    .map(([k, v]) => `<label class="check"><input type="checkbox" value="${k}" ${S.types.has(k) ? "checked" : ""}> ${esc(v)} <span class="muted">(${counts[k].toLocaleString()})</span></label>`).join("");
  $("types").querySelectorAll("input").forEach(cb => cb.onchange = () => {
    cb.checked ? S.types.add(cb.value) : S.types.delete(cb.value);
    update();
  });
}

// ------------------------------------------------------------------ actions
function update() { recountAll(); render(); renderDetails(); renderWhatIf(); renderDistricts(); writeHash(); }

function selectHospital(i) {
  S.sel = i;
  if (i >= 0) S.place = null;
  S.version++;
  render(); renderDetails(); openDrawer();
}

function toggleClosed(id) {
  S.closed.has(id) ? S.closed.delete(id) : S.closed.add(id);
  if (S.closed.has(id)) S.sel = -1;
  update();
}

function setT(idx) {
  S.t = STOPS[idx];
  $("t").value = idx;
  $("tout").textContent = S.t < 60 ? S.t : (S.t / 60);
  $("tunit").textContent = S.t < 60 ? "minutes" : (S.t === 60 ? "hour" : "hours");
  $("t").setAttribute("aria-valuetext", fmtT(S.t));
  recountAll(); ensureLoaded(); render(); renderDetails(); renderWhatIf(); renderDistricts(); writeHash();
}

function status(msg) { const s = $("status"); s.hidden = !msg; s.textContent = msg || ""; }
function openDrawer() { $("panel").classList.remove("closed"); $("drawer").setAttribute("aria-expanded", "true"); }

function writeHash() {
  const v = S.view, p = new URLSearchParams();
  p.set("t", S.t); p.set("at", `${v.latitude.toFixed(3)},${v.longitude.toFixed(3)},${v.zoom.toFixed(1)}`);
  if (S.closed.size) p.set("closed", [...S.closed].join("."));
  history.replaceState(null, "", "#" + p.toString());
}

function readHash() {
  const p = new URLSearchParams(location.hash.slice(1));
  const t = +p.get("t"); if (STOPS.includes(t)) S.t = t;
  const at = (p.get("at") || "").split(",").map(Number);
  if (at.length === 3 && at.every(Number.isFinite)) S.view = {...S.view, latitude: at[0], longitude: at[1], zoom: at[2]};
  (p.get("closed") || "").split(".").filter(Boolean).forEach(id => S.closed.add(id));
  return at.length === 3;
}

$("t").oninput = e => setT(+e.target.value);
$("drawer").onclick = () => {
  const p = $("panel"); p.classList.toggle("closed");
  $("drawer").setAttribute("aria-expanded", String(!p.classList.contains("closed")));
};
$("locate").onclick = () => {
  if (!navigator.geolocation) return status("Location is not available in this browser");
  status("Finding you…");
  navigator.geolocation.getCurrentPosition(pos => {
    status();
    const {latitude: lat, longitude: lon} = pos.coords;
    S.place = {lat, lon}; S.sel = -1;
    flyTo(lon, lat, 9);
    setTimeout(renderDetails, 1200);
  }, () => status("Could not get your location"), {timeout: 10000});
};

// ------------------------------------------------------------------ start
(async function start() {
  const gh = location.hostname.match(/^([^.]+)\.github\.io$/);
  if (gh && false) $("repo-link").href = `https://github.com/${gh[1]}/${location.pathname.split("/")[1] || gh[1] + ".github.io"}`;
  const fromHash = readHash();
  try {
    const hj = await getJSON("data/hospitals.json");
    H = hj.hospitals; H.forEach((h, i) => byId.set(h.id, i));
  } catch (e) { console.warn("no hospital list yet", e); }
  try { META = await getJSON("data/meta.json"); } catch (e) { /* not built yet */ }
  try { DISTRICTS = await getJSON("districts.geojson"); } catch (e) { console.warn(e); }
  deckgl.setProps({initialViewState: S.view});
  renderTypes(); renderProgress();
  setT(STOPS.indexOf(S.t));
  if (window.matchMedia("(max-width:760px)").matches) $("panel").classList.add("closed");
})();
})();
