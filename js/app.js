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
let nav = null;

// ---------- Mapa ----------
let map = null, meMarker = null, pinMarkers = [];
function initMap() {
  if (!window.maplibregl) { $("#mapFallback").hidden = false; return; }
  map = new maplibregl.Map({
    container: "map",
    style: {
      version: 8,
      sources: { osm: { type: "raster", tiles: ["https://tile.openstreetmap.org/{z}/{x}/{y}.png"], tileSize: 256, attribution: "© OpenStreetMap contributors" } },
      layers: [
        { id: "bg", type: "background", paint: { "background-color": "#0a0f1a" } },
        { id: "osm", type: "raster", source: "osm", paint: { "raster-saturation": -0.55, "raster-brightness-max": 0.72, "raster-contrast": 0.08 } }
      ]
    },
    center: [-99.1332, 19.4326], zoom: 11, attributionControl: { compact: true }
  });
  map.on("load", () => {
    map.addSource("route", { type: "geojson", data: { type: "FeatureCollection", features: [] } });
    map.addLayer({ id: "route-casing", type: "line", source: "route", paint: { "line-color": "#04122e", "line-width": 9, "line-opacity": .85 }, layout: { "line-cap": "round", "line-join": "round" } });
    map.addLayer({ id: "route-line", type: "line", source: "route", paint: { "line-color": ["get", "color"], "line-width": 5.5 }, layout: { "line-cap": "round", "line-join": "round" } });
    drawRoute();
  });
  map.on("click", e => {
    if (nav) return;
    const p = points[selectedPoint];
    p.lat = e.lngLat.lat; p.lon = e.lngLat.lng; p.name = "Punto en el mapa";
    renderPoints(); drawPins(); openPlanner(true);
    toast(`${p.label} fijado en el mapa`);
  });
  map.on("dragstart", () => { following = false; });
}
function drawPins() {
  pinMarkers.forEach(m => m.remove()); pinMarkers = [];
  if (!map) return;
  points.forEach((p, i) => {
    if (p.lat == null) return;
    const el = document.createElement("div");
    el.className = "pin" + (i === points.length - 1 ? " dest" : i ? " stop" : "");
    el.innerHTML = `<span>${i === 0 ? "A" : i === points.length - 1 ? "B" : i}</span>`;
    pinMarkers.push(new maplibregl.Marker({ element: el }).setLngLat([p.lon, p.lat]).addTo(map));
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
function fitRoute() {
  if (!map || !route) return;
  const b = new maplibregl.LngLatBounds();
  route.steps.forEach(s => (s.coords || []).forEach(c => b.extend(c)));
  if (!b.isEmpty()) map.fitBounds(b, { padding: { top: 150, bottom: 240, left: 50, right: 50 }, bearing: 0 });
}

// ---------- Buscador ----------
async function searchPlaces(q) {
  const url = `https://nominatim.openstreetmap.org/search?format=jsonv2&limit=6&countrycodes=mx&viewbox=-99.4,19.65,-98.85,19.0&bounded=0&q=${encodeURIComponent(q)}`;
  const r = await fetch(url, { headers: { "Accept-Language": "es" } });
  return (await r.json()).map(x => ({ name: x.display_name.split(",").slice(0, 2).join(","), sub: x.display_name, lat: +x.lat, lon: +x.lon }));
}
function wireSearch(input, resultsEl, onPick) {
  let timer;
  input.addEventListener("input", () => {
    clearTimeout(timer);
    const q = input.value.trim();
    if (q.length < 3) { resultsEl.innerHTML = ""; return; }
    timer = setTimeout(async () => {
      try {
        const res = await searchPlaces(q);
        resultsEl.innerHTML = "";
        res.forEach(r => {
          const b = document.createElement("button"); b.type = "button";
          b.innerHTML = `${r.name}<small>${r.sub}</small>`;
          b.onclick = () => { onPick(r); resultsEl.innerHTML = ""; };
          resultsEl.appendChild(b);
        });
        if (!res.length) resultsEl.innerHTML = `<button type="button">Sin resultados, prueba con otra búsqueda</button>`;
      } catch { toast("No se pudo buscar. Revisa tu conexión."); }
    }, 450);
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
async function calculate() {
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
    renderSummary(); drawRoute(); drawPins(); fitRoute(); openPlanner(false);
    $("#summary").classList.add("open");
    saveHistory();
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
  nav = null; gyro = false; following = false;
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
  if ("serviceWorker" in navigator) navigator.serviceWorker.register("sw.js").catch(() => {});
})();
