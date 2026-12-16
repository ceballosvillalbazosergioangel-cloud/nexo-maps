// Grafo Metro + Metrobús CDMX desde estaciones oficiales (datos abiertos CDMX).
export const hav = (a, b) => {
  const R = 6371000, dLa = (b.lat - a.lat) * Math.PI / 180, dLo = (b.lon - a.lon) * Math.PI / 180;
  const s = Math.sin(dLa / 2) ** 2 + Math.cos(a.lat * Math.PI / 180) * Math.cos(b.lat * Math.PI / 180) * Math.sin(dLo / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(s));
};
const norm = s => s.toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/[^a-z0-9]/g, "");
let stations = null, adj = null;
export async function loadTransit() {
  if (stations) return stations;
  stations = await (await fetch("data/stations.json")).json();
  stations.forEach((s, i) => s.id = i);
  adj = stations.map(() => []);
  const groups = {};
  stations.forEach(s => (groups[s.s + "|" + s.l] ??= []).push(s));
  for (const g of Object.values(groups))
    for (let i = 0; i + 1 < g.length; i++) {
      const d = hav(g[i], g[i + 1]);
      if (d > 4000) continue; // evita saltos por orden imperfecto del dataset
      const t = d / 7.5 + 45; // ~27 km/h + parada, segundos
      adj[g[i].id].push({ to: g[i + 1].id, t, d, kind: "ride" });
      adj[g[i + 1].id].push({ to: g[i].id, t, d, kind: "ride" });
    }
  const byName = {};
  stations.forEach(s => (byName[norm(s.n)] ??= []).push(s));
  for (const g of Object.values(byName))
    for (const a of g) for (const b of g)
      if (a.id !== b.id && hav(a, b) < 600)
        adj[a.id].push({ to: b.id, t: 300 + hav(a, b) / 1.2, d: hav(a, b), kind: "transfer" });
  return stations;
}
export function nearestStations(p, n = 6) {
  return [...stations].sort((a, b) => hav(p, a) - hav(p, b)).slice(0, n);
}
// Dijkstra desde varios orígenes (con costo de caminata) a varios destinos.
export function transitPath(from, to) {
  const starts = nearestStations(from), goals = new Set(nearestStations(to).map(s => s.id));
  const dist = new Map(), prev = new Map(), pq = [];
  for (const s of starts) {
    const w = hav(from, s) / 1.25 + 120;
    dist.set(s.id, w); prev.set(s.id, { from: null, access: s }); pq.push([w, s.id]);
  }
  let end = null;
  while (pq.length) {
    pq.sort((a, b) => a[0] - b[0]);
    const [d, u] = pq.shift();
    if (d > (dist.get(u) ?? Infinity)) continue;
    if (goals.has(u)) { end = u; break; }
    for (const e of adj[u]) {
      const nd = d + e.t + (e.kind === "transfer" ? 60 : 0);
      if (nd < (dist.get(e.to) ?? Infinity)) { dist.set(e.to, nd); prev.set(e.to, { from: u, edge: e }); pq.push([nd, e.to]); }
    }
  }
  if (end === null) return null;
  const path = [];
  for (let cur = end; cur !== null && cur !== undefined;) {
    path.unshift(stations[cur]);
    cur = prev.get(cur)?.from;
  }
  const egress = hav(to, stations[end]) / 1.25;
  return { path, seconds: dist.get(end) + egress, access: path[0], egressStation: stations[end] };
}
// Agrupa el camino en tramos por línea para instrucciones y precios.
export function transitSegments(path) {
  const segs = [];
  const clean = path.filter((s, i) => !i || norm(s.n) !== norm(path[i - 1].n) || s.l !== path[i - 1].l || s.s !== path[i - 1].s);
  for (const s of clean) {
    const last = segs[segs.length - 1];
    if (last && last.system === s.s && last.line === s.l) last.stations.push(s);
    else segs.push({ system: s.s, line: s.l, stations: [s] });
  }
  return segs.filter(s => s.stations.length > 1 || segs.length === 1);
}
