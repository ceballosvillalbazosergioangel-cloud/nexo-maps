import { store } from "./store.js";
import { loadTransit, transitPath, transitSegments, hav } from "./transit.js";

const $ = s => document.querySelector(s);
const fmtMin = s => s < 3600 ? `${Math.max(1, Math.round(s / 60))} min` : `${Math.floor(s / 3600)}h${String(Math.round(s % 3600 / 60)).padStart(2, "0")}`;
const fmtKm = m => m < 1000 ? `${Math.round(m)} m` : `${(m / 1000).toFixed(1)} km`;
const fmtTime = d => d.toLocaleTimeString("es-MX", { hour: "2-digit", minute: "2-digit" });
const bearing = (a, b) => {
  const y = Math.sin((b.lon - a.lon) * Math.PI / 180) * Math.cos(b.lat * Math.PI / 180);
  const x = Math.cos(a.lat * Math.PI / 180) * Math.sin(b.lat * Math.PI / 180) -
    Math.sin(a.lat * Math.PI / 180) * Math.cos(b.lat * Math.PI / 180) * Math.cos((b.lon - a.lon) * Math.PI / 180);
  return (Math.atan2(y, x) * 180 / Math.PI + 360) % 360;
};
// Giro desde la geometría: diferencia de rumbos, positivo = derecha.
export const turnSide = (inB, outB) => {
  const d = ((outB - inB + 540) % 360) - 180;
  if (Math.abs(d) < 25) return "straight";
  if (Math.abs(d) > 155) return "uturn";
  return d > 0 ? "right" : "left";
};
const arrows = { left: "↰", right: "↱", straight: "↑", uturn: "↩" };
function toast(msg, ms = 3200) {
  const t = $("#toast"); t.textContent = msg; t.hidden = false;
  clearTimeout(t._h); t._h = setTimeout(() => t.hidden = true, ms);
}

// ---------- Estado ----------
let mode = "transit";
let points = [
  { label: "Origen", name: "", lat: null, lon: null },
  { label: "Destino", name: "", lat: null, lon: null }
];
let selectedPoint = 1;
let route = null; // {steps:[{ico,text,sub,seconds,meters,cost,coords:[[lon,lat]..],maneuver}],seconds,meters,cost}
let fares = { metro: 5, metrobus: 6, mexibus: 9, combi: 12, gasolinaKm: 2.2 };
let me = null, heading = null, gyro = false, following = false, voiceOn = false;
let nav = null, rerouting = false, lastReroute = 0;

// ---------- Mapa ----------
// MapLibre con respaldo de CDN: si un CDN falla o tarda, prueba el siguiente.
const MAPLIBRE_CDNS = [
  "lib/", // copia propia en el repo: no depende de ningún CDN
  "https://cdn.jsdelivr.net/npm/maplibre-gl@4.7.1/dist/",
  "https://unpkg.com/maplibre-gl@4.7.1/dist/",
  "https://cdnjs.cloudflare.com/ajax/libs/maplibre-gl/4.7.1/"
];
function loadScript(src, timeout = 9000) {
  return new Promise((resolve, reject) => {
    const el = document.createElement("script");
    const t = setTimeout(() => { el.remove(); reject(new Error("timeout")); }, timeout);
    el.src = src; el.async = true;
    el.onload = () => { clearTimeout(t); resolve(); };
    el.onerror = () => { clearTimeout(t); el.remove(); reject(new Error("load")); };
    document.head.appendChild(el);
  });
}
async function loadMapLibre() {
  if (window.maplibregl) return true;
  for (const base of MAPLIBRE_CDNS) {
    try {
      const css = document.createElement("link");
      css.rel = "stylesheet"; css.href = base + "maplibre-gl.css";
      document.head.appendChild(css);
      await loadScript(base + "maplibre-gl.js");
      if (window.maplibregl) return true;
    } catch { /* prueba el siguiente CDN */ }
  }
  return false;
}
let map = null, meMarker = null, pinMarkers = [], mapReady = false, tileErrors = 0, tilesFellBack = false;
// OpenFreeMap oscuro: vectorial, gratis y sin llave (CARTO ahora exige API key).
const DARK_STYLE = "https://tiles.openfreemap.org/styles/dark";
const OSM_STYLE = {
  version: 8,
  sources: { base: { type: "raster", tiles: ["https://tile.openstreetmap.org/{z}/{x}/{y}.png"], tileSize: 256,
    attribution: '© <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors' } },
  layers: [
    { id: "bg", type: "background", paint: { "background-color": "#0a0f1a" } },
    { id: "base", type: "raster", source: "base", paint: { "raster-saturation": -0.55, "raster-brightness-max": 0.72 } }
  ]
};
function mapStatus(msg, retry = false) {
  const fb = $("#mapFallback");
  fb.hidden = false;
  $("#mapStatus").textContent = msg;
  $("#mapRetry").hidden = !retry;
}
async function initMap() {
  mapStatus("Cargando mapa…");
  if (!(await loadMapLibre())) {
    mapStatus("No se pudo cargar el mapa. Revisa tu conexión y reintenta.", true);
    return;
  }
  try {
    map = new maplibregl.Map({
      container: "map",
      style: DARK_STYLE,
      center: [-99.1332, 19.4326], zoom: 11, minZoom: 3, maxZoom: 19, attributionControl: { compact: true },
      scrollZoom: true, touchZoomRotate: true, doubleClickZoom: true, dragPan: true, keyboard: true
    });
  } catch {
    mapStatus("Tu navegador no pudo iniciar el mapa. Reintenta o actualiza el navegador.", true);
    return;
  }
  const loadTimeout = setTimeout(() => {
    if (!mapReady) mapStatus("El mapa está tardando. Revisa tu conexión o reintenta.", true);
  }, 15000);
  const addRouteLayers = () => {
    if (!map.getSource("route")) {
      map.addSource("route", { type: "geojson", data: { type: "FeatureCollection", features: [] } });
      map.addLayer({ id: "route-casing", type: "line", source: "route", paint: { "line-color": "#04122e", "line-width": 9, "line-opacity": .85 }, layout: { "line-cap": "round", "line-join": "round" } });
      map.addLayer({ id: "route-line", type: "line", source: "route", paint: { "line-color": ["get", "color"], "line-width": 5.5 }, layout: { "line-cap": "round", "line-join": "round" } });
    }
    drawRoute(); drawPins();
    if (me) ensureMeMarker();
  };
  map.on("style.load", () => { addRouteLayers(); $("#mapFallback").hidden = true; });
  map.on("load", () => {
    mapReady = true; clearTimeout(loadTimeout);
    $("#mapFallback").hidden = true;
  });
  map.on("error", e => {
    // Si el estilo/tiles principal falla, cambia a raster OSM sin tumbar la app.
    if (!tilesFellBack && ++tileErrors >= 4) {
      tilesFellBack = true;
      try { map.setStyle(OSM_STYLE); } catch { /* sin respaldo */ }
    }
  });
  map.on("click", e => {
    if (nav) return;
    const p = points[selectedPoint];
    p.lat = e.lngLat.lat; p.lon = e.lngLat.lng; p.name = "Punto en el mapa";
    renderPoints(); drawPins(); openPlanner(true);
    toast(`${p.label} fijado en el mapa`);
  });
  map.on("dragstart", () => { following = false; });
  map.touchZoomRotate.enable(); map.scrollZoom.enable(); map.doubleClickZoom.enable();
}
function drawPins() {
  pinMarkers.forEach(m => m.remove()); pinMarkers = [];
  if (!map) return;
  points.forEach((p, i) => {
    if (p.lat == null) return;
    const el = document.createElement("div");
    el.className = "pin" + (i === points.length - 1 ? " dest" : i ? " stop" : "");
    el.innerHTML = `<span>${i === 0 ? "A" : i === points.length - 1 ? "B" : i}</span>`;
    const marker = new maplibregl.Marker({ element: el, draggable: true }).setLngLat([p.lon, p.lat]).addTo(map);
    marker.on("dragend", () => {
      const ll = marker.getLngLat();
      p.lat = ll.lat; p.lon = ll.lng;
      if (!/ajustado/.test(p.name)) p.name = (p.name || p.label) + " (ajustado)";
      renderPoints();
      toast(`${p.label} ajustado. Recalcula si ya tenías ruta.`);
    });
    pinMarkers.push(marker);
  });
}
function drawRoute() {
  if (!map?.getSource("route")) return;
  const features = (route?.steps || []).filter(s => s.coords?.length > 1).map(s => ({
    type: "Feature", properties: { color: s.color || "#0B6BFF" },
    geometry: { type: "LineString", coordinates: s.coords }
  }));
  map.getSource("route").setData({ type: "FeatureCollection", features });
}

function drawRemaining(near) {
  if (!map?.getSource("route") || !nav) return;
  const features = [];
  nav.steps.forEach((s, si) => {
    if (si < nav.idx || !s.coords?.length) return;
    let coords = s.coords;
    if (si === nav.idx && near && near.si === si) {
      coords = coords.slice(Math.max(0, near.ci));
      if (me) coords = [[me.lon, me.lat], ...coords];
    }
    if (coords.length > 1) features.push({ type: "Feature", properties: { color: s.color || "#0B6BFF" },
      geometry: { type: "LineString", coordinates: coords } });
  });
  map.getSource("route").setData({ type: "FeatureCollection", features });
}
function fitRoute() {
  if (!map || !route) return;
  const b = new maplibregl.LngLatBounds();
  route.steps.forEach(s => (s.coords || []).forEach(c => b.extend(c)));
  if (!b.isEmpty()) map.fitBounds(b, { padding: { top: 150, bottom: 240, left: 50, right: 50 }, bearing: 0 });
}

// ---------- Buscador ----------
// Photon + Nominatim + estaciones locales, con sesgo a tu ubicación / centro del mapa.
const normQ = s => s.toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "");
const TYPE_LABELS = { mall: "Centro comercial", cinema: "Cine", supermarket: "Supermercado", restaurant: "Restaurante",
  cafe: "Café", fast_food: "Comida rápida", hospital: "Hospital", school: "Escuela", university: "Universidad",
  park: "Parque", station: "Estación", train_station: "Estación", bus_station: "Terminal", residential: "Calle",
  neighbourhood: "Colonia", suburb: "Colonia", city: "Ciudad", town: "Localidad", house: "Dirección",
  building: "Edificio", shop: "Tienda", pharmacy: "Farmacia", bank: "Banco", fuel: "Gasolinera", parking: "Estacionamiento" };
function searchBias() {
  if (me) return me;
  if (map) { const c = map.getCenter(); return { lat: c.lat, lon: c.lng }; }
  return { lat: 19.4326, lon: -99.1332 };
}
function parseCoords(q) {
  const m = q.trim().match(/^(-?\d{1,2}(?:\.\d+)?)[,\s]+(-?\d{1,3}(?:\.\d+)?)$/);
  if (!m) return null;
  const lat = +m[1], lon = +m[2];
  if (Math.abs(lat) > 90 || Math.abs(lon) > 180) return null;
  return [{ name: `Coordenadas ${lat.toFixed(5)}, ${lon.toFixed(5)}`, sub: "Punto exacto pegado", type: "Coordenadas", lat, lon, score: 100 }];
}
async function stationResults(q) {
  try {
    const stations = await loadTransit();
    const nq = normQ(q).replace(/^(metro|metrobus|estacion)\s+/, "");
    if (nq.length < 3) return [];
    return stations
      .filter(st => normQ(st.n).includes(nq))
      .slice(0, 6)
      .map(st => ({ name: `${st.s} ${st.n}`, sub: `Línea ${st.l} · estación`, type: "Estación",
        lat: st.lat, lon: st.lon, score: normQ(st.n) === nq ? 95 : 80 }));
  } catch { return []; }
}
async function photonResults(q, bias, signal) {
  const url = `https://photon.komoot.io/api/?q=${encodeURIComponent(q)}&limit=8&lat=${bias.lat}&lon=${bias.lon}`;
  const d = await (await fetch(url, { signal })).json();
  return (d.features || []).map(f => {
    const p = f.properties, [lon, lat] = f.geometry.coordinates;
    const street = [p.street, p.housenumber].filter(Boolean).join(" ");
    const area = [p.district, p.city, p.state, p.postcode].filter(Boolean).join(", ");
    return { name: p.name || street || area, sub: [street, area].filter(Boolean).join(" · "),
      type: TYPE_LABELS[p.osm_value] || TYPE_LABELS[p.type] || "Lugar", lat, lon, score: 60 };
  }).filter(r => r.name && r.lat > 18.8 && r.lat < 20.2 && r.lon > -99.6 && r.lon < -98.6);
}
async function nominatimResults(q, bias, signal) {
  const url = `https://nominatim.openstreetmap.org/search?format=jsonv2&limit=8&countrycodes=mx&addressdetails=1&viewbox=${bias.lon - .35},${bias.lat + .25},${bias.lon + .35},${bias.lat - .25}&bounded=0&q=${encodeURIComponent(q)}`;
  const d = await (await fetch(url, { signal, headers: { "Accept-Language": "es" } })).json();
  return d.map(x => {
    const a = x.address || {};
    const street = [a.road, a.house_number].filter(Boolean).join(" ");
    return { name: x.name || street || x.display_name.split(",")[0],
      sub: x.display_name, type: TYPE_LABELS[x.type] || TYPE_LABELS[x.class] || "Lugar",
      lat: +x.lat, lon: +x.lon, score: 55 + (+x.importance || 0) * 20 };
  });
}
async function searchPlaces(q, signal) {
  const coords = parseCoords(q);
  if (coords) return coords;
  const bias = searchBias();
  const settled = await Promise.allSettled([
    stationResults(q), photonResults(q, bias, signal), nominatimResults(q, bias, signal)
  ]);
  const all = settled.flatMap(r => r.status === "fulfilled" ? r.value : []);
  const seen = new Set(), out = [];
  for (const r of all) {
    const key = normQ(r.name) + "|" + r.lat.toFixed(3) + "|" + r.lon.toFixed(3);
    if (seen.has(key)) continue;
    seen.add(key);
    r.dist = hav(bias, r);
    out.push(r);
  }
  // Relevancia primero; a igualdad, lo más cercano.
  out.sort((a, b) => (b.score - Math.min(30, b.dist / 2000)) - (a.score - Math.min(30, a.dist / 2000)));
  return out.slice(0, 8);
}
function wireSearch(input, resultsEl, onPick) {
  let timer, ctrl;
  input.addEventListener("input", () => {
    clearTimeout(timer); ctrl?.abort();
    const q = input.value.trim();
    if (q.length < 3) { resultsEl.innerHTML = ""; return; }
    resultsEl.innerHTML = `<div class="searching">Buscando…</div>`;
    timer = setTimeout(async () => {
      ctrl = new AbortController();
      try {
        const res = await searchPlaces(q, ctrl.signal);
        resultsEl.innerHTML = "";
        res.forEach(r => {
          const b = document.createElement("button"); b.type = "button"; b.className = "result";
          const dist = r.dist != null ? ` · a ${fmtKm(r.dist)}` : "";
          b.innerHTML = `<b>${r.name}</b><span class="rtype">${r.type || "Lugar"}${dist}</span><small>${r.sub || ""}</small>`;
          b.onclick = () => { onPick(r); resultsEl.innerHTML = ""; };
          resultsEl.appendChild(b);
        });
        if (!res.length) resultsEl.innerHTML = `<div class="searching">Sin resultados. Prueba con colonia, código postal o pega coordenadas.</div>`;
      } catch (e) {
        if (e.name !== "AbortError") resultsEl.innerHTML = `<div class="searching">No se pudo buscar. Revisa tu conexión.</div>`;
      }
    }, 250);
  });
}

// ---------- Puntos A/B/paradas ----------
function renderPoints() {
  const box = $("#points"); box.innerHTML = "";
  points.forEach((p, i) => {
    p.label = i === 0 ? "Origen" : i === points.length - 1 ? "Destino" : `Parada ${i}`;
    const row = document.createElement("div"); row.className = "point";
    row.innerHTML = `<div class="dot">${i === 0 ? "A" : i === points.length - 1 ? "B" : i}</div>
      <div><input placeholder="${p.label}: busca un lugar" value="${p.name.replace(/"/g, "&quot;")}" aria-label="${p.label}"><div class="results"></div>
      ${i > 0 && i < points.length - 1 ? `<label class="field">Espera (min) <input type="number" min="0" value="${p.wait || 0}" data-wait></label>` : ""}</div>
      ${points.length > 2 && i > 0 && i < points.length - 1 ? `<button class="remove-point" type="button" aria-label="Quitar parada">✕</button>` : "<span></span>"}`;
    const input = row.querySelector("input");
    input.addEventListener("focus", () => selectedPoint = i);
    wireSearch(input, row.querySelector(".results"), r => {
      Object.assign(p, r); input.value = r.name; drawPins();
      if (map) map.flyTo({ center: [r.lon, r.lat], zoom: Math.max(map.getZoom(), 16) });
      $("#routePillText").textContent = points.map(x => x.name || x.label).join(" → ");
    });
    row.querySelector("[data-wait]")?.addEventListener("change", e => p.wait = Math.max(0, +e.target.value || 0));
    row.querySelector(".remove-point")?.addEventListener("click", () => { points.splice(i, 1); renderPoints(); drawPins(); });
    box.appendChild(row);
  });
}
function openPlanner(open) { $("#planner").hidden = !open; }

// ---------- Ruteo ----------
async function osrm(profile, a, b) {
  const url = `https://router.project-osrm.org/route/v1/${profile}/${a.lon},${a.lat};${b.lon},${b.lat}?overview=full&geometries=geojson&steps=true`;
  const d = await (await fetch(url)).json();
  if (d.code !== "Ok") throw new Error("Sin ruta por calles entre esos puntos.");
  return d.routes[0];
}
function streetSteps(r, profile) {
  const steps = [];
  for (const leg of r.legs) for (const s of leg.steps) {
    if (s.distance < 15 && s.maneuver.type !== "arrive") continue;
    const coords = s.geometry.coordinates;
    let side = "straight";
    if (coords.length > 2) {
      const p = c => ({ lat: c[1], lon: c[0] });
      side = turnSide(bearing(p(coords[0]), p(coords[1])), bearing(p(coords[coords.length - 2]), p(coords[coords.length - 1])));
    }
    const verb = s.maneuver.type === "arrive" ? "Llegas a tu destino"
      : side === "left" ? "Gira a la izquierda" : side === "right" ? "Gira a la derecha"
      : side === "uturn" ? "Da vuelta en U" : "Sigue derecho";
    steps.push({
      ico: profile === "foot" ? "🚶" : "🚗", arrow: arrows[side],
      text: verb + (s.name ? ` hacia ${s.name}` : ""),
      sub: fmtKm(s.distance), seconds: profile === "foot" ? s.distance / 1.25 : s.duration,
      meters: s.distance, cost: 0, coords, color: profile === "foot" ? "#f2c66d" : "#0B6BFF"
    });
  }
  return steps;
}
async function legRoute(a, b) {
  if (mode === "walking" || mode === "driving") {
    const profile = mode === "walking" ? "foot" : "driving";
    const r = await osrm(profile, a, b);
    const steps = streetSteps(r, profile);
    const seconds = mode === "walking" ? r.distance / 1.25 : r.duration;
    const cost = mode === "driving" ? r.distance / 1000 * fares.gasolinaKm : 0;
    if (cost && steps.length) steps[0].cost = cost;
    return { steps, seconds, meters: r.distance, cost };
  }
  await loadTransit();
  const tp = transitPath(a, b);
  if (!tp || hav(a, tp.access) > 3500 || hav(b, tp.egressStation) > 3500) {
    const r = await osrm("foot", a, b);
    const steps = streetSteps(r, "foot");
    steps.unshift({ ico: "ℹ️", arrow: "↑", text: "Sin estación cercana: ruta caminando", sub: "", seconds: 0, meters: 0, cost: 0, coords: [], color: "#f2c66d" });
    return { steps, seconds: r.distance / 1.25, meters: r.distance, cost: 0 };
  }
  const steps = [];
  const walkTo = async (from, to, label) => {
    try {
      const r = await osrm("foot", from, to);
      return { ico: "🚶", arrow: "↑", text: label, sub: `${fmtKm(r.distance)} · ${fmtMin(r.distance / 1.25)}`,
        seconds: r.distance / 1.25, meters: r.distance, cost: 0,
        coords: r.geometry.coordinates, color: "#f2c66d", street: streetSteps(r, "foot") };
    } catch {
      const d = hav(from, to);
      return { ico: "🚶", arrow: "↑", text: label, sub: `${fmtKm(d)} aprox.`, seconds: d / 1.25, meters: d, cost: 0,
        coords: [[from.lon, from.lat], [to.lon, to.lat]], color: "#f2c66d" };
    }
  };
  steps.push(await walkTo(a, tp.access, `Camina a ${tp.access.s} ${tp.access.n} (Línea ${tp.access.l})`));
  let cost = 0, meters = steps[0].meters;
  for (const seg of transitSegments(tp.path)) {
    const first = seg.stations[0], last = seg.stations[seg.stations.length - 1];
    const d = seg.stations.reduce((acc, s, i) => i ? acc + hav(seg.stations[i - 1], s) : acc, 0);
    const fare = seg.system === "Metro" ? fares.metro : fares.metrobus;
    cost += fare; meters += d;
    steps.push({
      ico: seg.system === "Metro" ? "🚇" : "🚌", arrow: "↑",
      text: `${seg.system} Línea ${seg.line}: ${first.n} → ${last.n}`,
      sub: `${seg.stations.length - 1} estaciones · baja en ${last.n}`,
      seconds: d / 7.5 + seg.stations.length * 45 + 180, meters: d, cost: fare,
      coords: seg.stations.map(s => [s.lon, s.lat]),
      color: seg.system === "Metro" ? "#ff7a1a" : "#19b36b",
      stations: seg.stations.map(s => s.n)
    });
  }
  const lastWalk = await walkTo(tp.egressStation, b, `Camina a ${b.name || "tu destino"}`);
  steps.push(lastWalk); meters += lastWalk.meters;
  return { steps, seconds: steps.reduce((x, s) => x + s.seconds, 0), meters, cost };
}
async function calculate(opts = {}) {
  if (points.some(p => p.lat == null)) { toast("Elige origen, paradas y destino primero."); openPlanner(true); return; }
  $("#calcBtn").textContent = "Calculando…"; $("#calcBtn").disabled = true;
  try {
    const steps = []; let seconds = 0, meters = 0, cost = 0;
    for (let i = 0; i + 1 < points.length; i++) {
      const leg = await legRoute(points[i], points[i + 1]);
      steps.push(...leg.steps); seconds += leg.seconds; meters += leg.meters; cost += leg.cost;
      const wait = (points[i + 1].wait || 0) * 60;
      if (wait && i + 2 < points.length) {
        steps.push({ ico: "⏸️", arrow: "↑", text: `Espera en ${points[i + 1].name || "la parada"}`, sub: fmtMin(wait), seconds: wait, meters: 0, cost: 0, coords: [], color: "#888" });
        seconds += wait;
      }
    }
    route = { steps, seconds, meters, cost, mode, points: structuredClone(points) };
    renderSummary(); drawRoute(); drawPins();
    if (!opts.keepNav) { fitRoute(); openPlanner(false); $("#summary").classList.add("open"); saveHistory(); }
  } catch (e) { toast(e.message || "No se pudo calcular la ruta."); }
  $("#calcBtn").textContent = "Calcular ruta"; $("#calcBtn").disabled = false;
}
function departDate() {
  const v = $("#departTime").value;
  const d = new Date();
  if (v) { const [h, m] = v.split(":").map(Number); d.setHours(h, m, 0, 0); }
  return d;
}
function renderSummary() {
  if (!route) return;
  const dep = departDate(), arr = new Date(dep.getTime() + route.seconds * 1000);
  $("#sumTime").textContent = fmtMin(route.seconds);
  $("#sumMeta").textContent = `${fmtKm(route.meters)} · sales ${fmtTime(dep)} · llegas ${fmtTime(arr)}`;
  $("#sumPrice").textContent = `$${route.cost.toFixed(route.cost % 1 ? 2 : 0)}`;
  $("#startTrip").disabled = false;
  $("#routePillText").textContent = points.map(p => p.name || p.label).join(" → ");
  const box = $("#steps"); box.innerHTML = "";
  route.steps.forEach(s => {
    const b = document.createElement("button"); b.className = "step"; b.type = "button";
    b.innerHTML = `<span class="ico">${s.ico}</span><span>${s.text}<small>${s.sub || ""} · ${fmtMin(s.seconds)}</small></span><span class="cost">${s.cost ? "$" + s.cost : ""}</span>`;
    b.onclick = () => { if (map && s.coords?.length) map.flyTo({ center: s.coords[0], zoom: 15 }); };
    box.appendChild(b);
  });
}

// ---------- Ubicación y brújula ----------
function ensureMeMarker() {
  if (!map || meMarker) return;
  const el = document.createElement("div"); el.className = "me-dot";
  el.innerHTML = `<div class="me-cone"></div>`;
  meMarker = new maplibregl.Marker({ element: el }).setLngLat([me.lon, me.lat]).addTo(map);
}
function onPosition(pos) {
  me = { lat: pos.coords.latitude, lon: pos.coords.longitude, speed: pos.coords.speed, gpsHeading: pos.coords.heading };
  ensureMeMarker();
  meMarker?.setLngLat([me.lon, me.lat]);
  if (heading == null && me.gpsHeading != null && me.speed > 0.8) setHeading(me.gpsHeading);
  if (following && map) map.easeTo({ center: [me.lon, me.lat], bearing: gyro && heading != null ? heading : map.getBearing(), duration: 600 });
  if (nav) updateNav();
}
function setHeading(h) {
  heading = h;
  const cone = document.querySelector(".me-cone");
  if (cone) cone.style.transform = `translateX(-50%) rotate(${gyro ? 0 : h - (map?.getBearing() || 0)}deg)`;
  if (gyro && map) map.easeTo({ bearing: h, duration: 250 });
}
async function enableCompass() {
  try {
    if (typeof DeviceOrientationEvent !== "undefined" && DeviceOrientationEvent.requestPermission)
      if (await DeviceOrientationEvent.requestPermission() !== "granted") { toast("Sin permiso de brújula; usaré el rumbo GPS al moverte."); return false; }
  } catch { /* sigue con GPS */ }
  const handler = e => {
    const h = e.webkitCompassHeading ?? (e.alpha != null ? (360 - e.alpha) % 360 : null);
    if (h != null) setHeading(h);
  };
  addEventListener("deviceorientationabsolute", handler);
  addEventListener("deviceorientation", handler);
  return true;
}
let watching = false;
async function locate(center = true) {
  if (!navigator.geolocation) { toast("Tu navegador no da ubicación."); return; }
  await enableCompass();
  if (!watching) {
    watching = true;
    navigator.geolocation.watchPosition(onPosition, () => toast("No pude obtener tu ubicación. Revisa el permiso."), { enableHighAccuracy: true, maximumAge: 3000 });
  }
  navigator.geolocation.getCurrentPosition(p => {
    onPosition(p);
    if (center && map) map.flyTo({ center: [me.lon, me.lat], zoom: Math.max(map.getZoom(), 15) });
  }, () => toast("No pude obtener tu ubicación. Revisa el permiso."), { enableHighAccuracy: true, timeout: 10000 });
}

// ---------- Iniciar viaje ----------
function flattenNavSteps() {
  const out = [];
  for (const s of route.steps) {
    if (s.street?.length) out.push(...s.street.map(x => ({ ...x, cost: 0 })));
    else if (s.coords?.length > 1) out.push(s);
  }
  return out;
}
async function startTrip() {
  if (!route) return;
  // Recalcula salida/llegada desde ahora, como cualquier viaje.
  $("#departTime").value = "";
  renderSummary();
  nav = { steps: flattenNavSteps(), idx: 0, started: Date.now(), remainingSec: route.seconds, remainingM: route.meters, announced: -1 };
  document.body.classList.add("navigating");
  $("#navView").hidden = false; $("#arrival").hidden = true;
  gyro = true; following = true;
  $("#gyroBtn").classList.add("on"); $("#navCompass").classList.add("on");
  await locate(false);
  if (map && me) map.flyTo({ center: [me.lon, me.lat], zoom: 16.5, bearing: heading || 0 });
  updateNav(true);
  speak("Viaje iniciado. " + (nav.steps[0]?.text || ""));
}
function speak(text) {
  if (!voiceOn || !window.speechSynthesis) return;
  const u = new SpeechSynthesisUtterance(text); u.lang = "es-MX";
  speechSynthesis.cancel(); speechSynthesis.speak(u);
}
function nearestOnRoute() {
  if (!me || !nav) return null;
  let best = null;
  nav.steps.forEach((s, si) => {
    (s.coords || []).forEach((c, ci) => {
      const d = hav(me, { lat: c[1], lon: c[0] });
      if (!best || d < best.d) best = { d, si, ci };
    });
  });
  return best;
}

async function rerouteFromMe() {
  if (!nav || !me || rerouting || Date.now() - lastReroute < 20000) return;
  rerouting = true; lastReroute = Date.now();
  toast("Recalculando ruta desde donde vas…"); speak("Recalculando ruta.");
  points[0] = { label: "Origen", name: "Mi ubicación", lat: me.lat, lon: me.lon };
  try {
    await calculate({ keepNav: true });
    if (nav) { nav.steps = flattenNavSteps(); nav.idx = 0; nav.announced = -1; updateNav(true); }
  } finally { rerouting = false; }
}
function updateNav(force = false) {
  if (!nav) return;
  const near = nearestOnRoute();
  if (near && near.si >= nav.idx) nav.idx = near.si;
  const step = nav.steps[Math.min(nav.idx, nav.steps.length - 1)];
  const next = nav.steps[nav.idx + 1];
  const doneM = nav.steps.slice(0, nav.idx).reduce((a, s) => a + s.meters, 0);
  const remainM = Math.max(0, route.meters - doneM);
  const remainSec = route.meters ? route.seconds * remainM / route.meters : route.seconds;
  nav.remainingM = remainM; nav.remainingSec = remainSec;
  const distToStepEnd = near ? Math.max(0, step.meters - 0) : step.meters;
  $("#maneuverArrow").textContent = step.arrow || "↑";
  $("#maneuverDist").textContent = near && near.d > 120 ? "Fuera de ruta" : `en ${fmtKm(Math.min(distToStepEnd, remainM || distToStepEnd))}`;
  $("#maneuverText").textContent = step.text;
  $("#maneuverSub").textContent = step.sub || "";
  const nm = $("#nextManeuver");
  if (next) { nm.hidden = false; nm.innerHTML = `<b>Luego</b> ${next.arrow || "↑"} ${next.text}`; } else nm.hidden = true;
  $("#speedVal").textContent = me?.speed != null ? Math.round(me.speed * 3.6) : 0;
  $("#navTime").textContent = fmtMin(remainSec);
  const arr = new Date(Date.now() + remainSec * 1000);
  const remainCost = nav.steps.slice(nav.idx).reduce((a, s) => a + (s.cost || 0), 0);
  $("#navMeta").textContent = `${fmtKm(remainM)} · llegada ${fmtTime(arr)}${remainCost ? ` · $${remainCost} por pagar` : ""}`;
  drawRemaining(near);
  if (near && near.d > 90 && !nav.arrived) rerouteFromMe();
  if (nav.announced !== nav.idx) { nav.announced = nav.idx; if (!force) speak(step.text); }
  if (remainM < 40 && nav.idx >= nav.steps.length - 1) arrive();
}
function arrive() {
  if (!nav || nav.arrived) return;
  nav.arrived = true;
  $("#arrivalMeta").textContent = `${fmtKm(route.meters)} · ${fmtMin((Date.now() - nav.started) / 1000)} · $${route.cost} estimado`;
  $("#arrival").hidden = false;
  speak("Llegaste a tu destino.");
}
function exitNav() {
  nav = null; drawRoute(); gyro = false; following = false;
  document.body.classList.remove("navigating");
  $("#navView").hidden = true;
  $("#gyroBtn").classList.remove("on");
  map?.easeTo({ bearing: 0 });
  fitRoute();
}

// ---------- Guardados / historial / tarifas ----------
async function saveHistory() {
  if (!store.user || !route) return;
  const h = await store.getData("history", []);
  h.unshift({ at: Date.now(), from: points[0].name, to: points[points.length - 1].name, seconds: route.seconds, cost: route.cost });
  await store.setData("history", h.slice(0, 30));
  renderAccount();
}
async function renderSaved() {
  const routes = await store.getData("routes", []);
  const favs = await store.getData("favorites", []);
  $("#savedHint").textContent = store.user
    ? `Tus guardados están en tu cuenta (${store.mode === "firebase" ? "Firebase" : "modo local en este navegador"}).`
    : "Inicia sesión para guardar tus rutas y lugares en tu cuenta.";
  const box = $("#savedList"); box.innerHTML = "";
  const add = (title, sub, onOpen, onDel) => {
    const d = document.createElement("div"); d.className = "saved-item";
    d.innerHTML = `<div><b>${title}</b><small>${sub}</small></div><div class="row"><button class="btn ghost">Abrir</button><button class="btn ghost">✕</button></div>`;
    d.querySelectorAll("button")[0].onclick = onOpen;
    d.querySelectorAll("button")[1].onclick = onDel;
    box.appendChild(d);
  };
  favs.forEach((f, i) => add("⭐ " + f.name, f.sub || "", () => {
    points[points.length - 1] = { label: "Destino", ...f }; renderPoints(); drawPins(); showPage("map"); openPlanner(true);
  }, async () => { favs.splice(i, 1); await store.setData("favorites", favs); renderSaved(); }));
  routes.forEach((r, i) => add("🛣️ " + r.name, `${fmtMin(r.seconds)} · $${r.cost}`, () => {
    points = structuredClone(r.points); mode = r.mode; syncModeChips(); renderPoints(); drawPins(); showPage("map"); calculate();
  }, async () => { routes.splice(i, 1); await store.setData("routes", routes); renderSaved(); }));
  if (!favs.length && !routes.length) box.innerHTML = `<p class="hint">Aún no tienes guardados.</p>`;
}
const fareLabels = { metro: "Metro", metrobus: "Metrobús", mexibus: "Mexibús", combi: "Combi / mototaxi (estimado)", gasolinaKm: "Gasolina por km (auto)" };
function renderFares() {
  const box = $("#fareFields"); box.innerHTML = "";
  for (const [k, label] of Object.entries(fareLabels)) {
    const l = document.createElement("label"); l.className = "field";
    l.innerHTML = `${label} ($) <input type="number" min="0" step="0.5" value="${fares[k]}" data-fare="${k}">`;
    box.appendChild(l);
  }
}
async function renderAccount() {
  const u = store.user;
  $("#authBox").hidden = !!u; $("#userBox").hidden = !u;
  if (u) {
    $("#userEmail").textContent = u.email + (store.mode === "local" ? " (modo local)" : "");
    const h = await store.getData("history", []);
    $("#historyList").innerHTML = h.length
      ? h.map(x => `<div class="saved-item"><div><b>${x.from || "Origen"} → ${x.to || "Destino"}</b><small>${new Date(x.at).toLocaleString("es-MX")} · ${fmtMin(x.seconds)} · $${x.cost}</small></div></div>`).join("")
      : `<p class="hint">Sin viajes todavía.</p>`;
  }
  renderSaved();
}

// ---------- Navegación por módulos ----------
function showPage(name) {
  document.querySelectorAll(".page").forEach(p => p.hidden = p.dataset.page !== name);
  document.querySelectorAll("#bottomBar button").forEach(b => b.classList.toggle("active", b.dataset.nav === name));
  $("#summary").style.display = name === "map" ? "" : "none";
  $("#mapButtons").style.display = name === "map" ? "" : "none";
}
function syncModeChips() {
  document.querySelectorAll("#modeChips .chip").forEach(c => c.classList.toggle("active", c.dataset.mode === mode));
}

// ---------- Eventos ----------
function wire() {
  $("#mapRetry").onclick = () => { if (map) { map.remove(); map = null; mapReady = false; } initMap(); };
  $("#brandPill").onclick = () => openPlanner($("#planner").hidden);
  $("#closePlanner").onclick = () => openPlanner(false);
  document.querySelectorAll("#modeChips .chip").forEach(c => c.onclick = () => { mode = c.dataset.mode; syncModeChips(); if (route) calculate(); });
  $("#addStop").onclick = () => { points.splice(points.length - 1, 0, { label: "Parada", name: "", lat: null, lon: null, wait: 0 }); renderPoints(); };
  $("#swapPoints").onclick = () => { points.reverse(); renderPoints(); drawPins(); };
  $("#useLocation").onclick = async () => {
    await locate(false);
    const wait = setInterval(() => {
      if (me) { clearInterval(wait); Object.assign(points[0], { name: "Mi ubicación", lat: me.lat, lon: me.lon }); renderPoints(); drawPins(); }
    }, 300);
    setTimeout(() => clearInterval(wait), 8000);
  };
  $("#calcBtn").onclick = calculate;
  $("#departTime").onchange = renderSummary;
  $("#sheetHandle").onclick = () => $("#summary").classList.toggle("open");
  $("#startTrip").onclick = startTrip;
  $("#locateBtn").onclick = () => { following = true; locate(true); };
  $("#gyroBtn").onclick = async () => {
    gyro = !gyro; $("#gyroBtn").classList.toggle("on", gyro);
    if (gyro) { await enableCompass(); following = true; await locate(false); toast("Giroscopio activo: el mapa gira contigo"); }
    else map?.easeTo({ bearing: 0 });
  };
  $("#fitBtn").onclick = fitRoute;
  $("#zoomInBtn").onclick = () => map?.zoomIn({ duration: 300 });
  $("#zoomOutBtn").onclick = () => map?.zoomOut({ duration: 300 });
  $("#expandBtn").onclick = () => document.body.classList.toggle("immersive");
  document.querySelectorAll("#bottomBar button").forEach(b => b.onclick = () => {
    const n = b.dataset.nav;
    if (n === "trip") { if (route) startTrip(); else { showPage("map"); openPlanner(true); toast("Primero calcula una ruta."); } return; }
    showPage(n);
    if (n === "saved") renderSaved();
    if (n === "fares") renderFares();
    if (n === "account") renderAccount();
  });
  $("#exitNav").onclick = exitNav;
  $("#finishTrip").onclick = exitNav;
  $("#navCenter").onclick = () => { following = true; if (me && map) map.flyTo({ center: [me.lon, me.lat], zoom: 16.5 }); };
  $("#navCompass").onclick = async () => {
    gyro = !gyro; $("#navCompass").classList.toggle("on", gyro);
    if (gyro) await enableCompass(); else map?.easeTo({ bearing: 0 });
  };
  $("#navVoice").onclick = () => {
    voiceOn = !voiceOn;
    $("#navVoice").textContent = voiceOn ? "🔊" : "🔇";
    $("#navVoice").classList.toggle("on", voiceOn);
    if (voiceOn) speak("Voz activada");
  };
  $("#navRecalc").onclick = async () => {
    if (!me) { toast("Espera tu ubicación para recalcular."); return; }
    points[0] = { label: "Origen", name: "Mi ubicación", lat: me.lat, lon: me.lon };
    const wasNav = true;
    await calculate();
    if (wasNav && route) startTrip();
  };
  $("#saveRoute").onclick = async () => {
    if (!route) return toast("Calcula una ruta primero.");
    if (!store.user) { showPage("account"); return toast("Inicia sesión para guardar en tu cuenta."); }
    const routes = await store.getData("routes", []);
    routes.unshift({ name: `${points[0].name} → ${points[points.length - 1].name}`, points, mode, seconds: route.seconds, cost: route.cost });
    await store.setData("routes", routes.slice(0, 50));
    toast("Ruta guardada en tu cuenta ⭐");
  };
  $("#shareRoute").onclick = async () => {
    const code = btoa(unescape(encodeURIComponent(JSON.stringify({ points, mode }))));
    $("#shareCode").value = code;
    try { await navigator.clipboard.writeText(code); toast("Código copiado. Compártelo con quien quieras."); }
    catch { toast("Copia el código de la caja."); }
  };
  $("#loadCode").onclick = () => {
    try {
      const d = JSON.parse(decodeURIComponent(escape(atob($("#shareCode").value.trim()))));
      points = d.points; mode = d.mode || "transit"; syncModeChips(); renderPoints(); drawPins(); calculate();
    } catch { toast("Ese código no es válido."); }
  };
  wireSearch($("#favSearch"), $("#favResults"), async r => {
    if (!store.user) { showPage("account"); return toast("Inicia sesión para guardar lugares."); }
    const favs = await store.getData("favorites", []);
    favs.unshift({ name: $("#favName").value.trim() || r.name, sub: r.sub, lat: r.lat, lon: r.lon });
    await store.setData("favorites", favs.slice(0, 50));
    $("#favName").value = ""; $("#favSearch").value = "";
    renderSaved(); toast("Lugar guardado ⭐");
  });
  $("#saveFares").onclick = async () => {
    document.querySelectorAll("[data-fare]").forEach(i => fares[i.dataset.fare] = Math.max(0, +i.value || 0));
    await store.setData("fares", fares);
    toast("Tarifas guardadas");
    if (route) calculate();
  };
  const authErr = e => $("#authMsg").textContent = e.message?.replace("Firebase: ", "") || "Algo salió mal, inténtalo otra vez.";
  $("#loginBtn").onclick = async () => { try { await store.login($("#authEmail").value.trim(), $("#authPass").value); renderAccount(); toast("Bienvenido a NEXO Maps 🕶️"); } catch (e) { authErr(e); } };
  $("#registerBtn").onclick = async () => { try { await store.register($("#authEmail").value.trim(), $("#authPass").value); renderAccount(); toast("Cuenta creada. Tus datos quedan protegidos."); } catch (e) { authErr(e); } };
  $("#resetBtn").onclick = async () => { try { $("#authMsg").textContent = await store.reset($("#authEmail").value.trim()); } catch (e) { authErr(e); } };
  $("#logoutBtn").onclick = async () => { await store.logout(); renderAccount(); };
}

// ---------- Arranque ----------
(async function boot() {
  initMap(); renderPoints(); wire(); syncModeChips();
  fares = { ...fares, ...(await store.getData("fares", {})) };
  await store.init(async () => { renderAccount(); fares = { ...fares, ...(await store.getData("fares", {})) }; });
  if ("serviceWorker" in navigator) {
    navigator.serviceWorker.register("sw.js", { updateViaCache: "none" })
      .then(reg => reg.update()).catch(() => {});
    let reloaded = false;
    navigator.serviceWorker.addEventListener("controllerchange", () => {
      if (!reloaded && sessionStorage.getItem("nm-sw-v2")) return;
      sessionStorage.setItem("nm-sw-v2", "1");
      if (!reloaded) { reloaded = true; location.reload(); }
    });
  }
})();
