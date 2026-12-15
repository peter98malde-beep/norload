// norload-traffic v3: trafikkmeldinger for kart og omkjøring.
//  - Statens vegvesen, åpen WFS (DATEX II 3.1 SituationSimple, GeoJSON, NLOD, uten innlogging). Tekst vises uendret.
//  - TomTom Traffic Incident Details v5 (nøkkel i Supabase Vault, hentes bare ved behov for et område, 30 min lager).
// GET ?bbox=minLon,minLat,maxLon,maxLat (valgfri; uten den kommer bare Vegvesen)
import { sb, cors, okOrigin, ipHash, secret, scrub, cacheGet, cachePut, take } from "./common.ts";
const VV_URL = "https://ogckart-sn1.atlas.vegvesen.no/datex_3_1/ows";
const UA = "Norload/1.0 (+https://peter98malde-beep.github.io/norload/)";
const VV_TTL = 5 * 60e3, TT_TTL = 30 * 60e3, TT_DAY_LIMIT = 60; // 60 kall/døgn = maks ca. 1 800 av 2 500 gratis i måneden
// Kode -> norsk (DATEX II secondaryTypes). Ukjent kode gir nøytral tekst, aldri gjetting.
const KODE: Record<string, string> = {
  roadClosed: "Stengt vei", closedPermanentlyForTheWinter: "Vinterstengt", roadworks: "Vegarbeid", temporaryTrafficLights: "Lysregulering",
  trafficBeingManuallyDirected: "Manuell dirigering", laneClosures: "Stengt kjørefelt", intermittentShortTermClosures: "Korte stengninger",
  narrowLanes: "Innsnevret vei", ferry: "Ferje", accident: "Ulykke", badWeather: "Dårlig vær", snowDrifts: "Snøfokk", slippery: "Glatt veg",
  objectOnTheRoad: "Gjenstand på vegen", brokenDownVehicle: "Havarert kjøretøy", animalsOnTheRoad: "Dyr på vegen", vehicleRecovery: "Bilberging",
  blastingWork: "Sprengningsarbeid", damagedRoadSurface: "Skadet vegdekke", contraflow: "Kjøring i motsatt kjørefelt", lanesDeviated: "Omlagte kjørefelt",
  useOfSpecifiedLanesOrCarriagewaysAllowed: "Bare noen kjørefelt åpne", followDiversionSigns: "Følg omkjøringsskilt",
};
const TYPE_NB: Record<string, string> = { Accident: "Ulykke", MaintenanceWorks: "Vegarbeid", ConstructionWorks: "Vegarbeid", WeatherRelatedRoadConditions: "Føreforhold", PoorEnvironmentConditions: "Dårlig vær", TransitInformation: "Ferje/kollektiv", RoadOrCarriagewayOrLaneManagement: "Trafikkregulering", GeneralObstruction: "Hindring", VehicleObstruction: "Kjøretøy i vegen", AnimalPresenceObstruction: "Dyr på vegen", InfrastructureDamageObstruction: "Skade på veginfrastruktur", EnvironmentalObstruction: "Hindring på vegen", RoadsideAssistance: "Bilberging", WinterDrivingManagement: "Vinterkjøring" };
const SKIP_ONLY = new Set(["speedRestrictionInOperation", "followDiversionSigns", "localTraffic", "useOfSpecifiedLanesOrCarriagewaysAllowed"]);
type Inc = { id: string; lat: number; lon: number; k: string; type: string; closed: boolean; partial?: boolean; text: string; loc?: string; road?: string; from?: string; until?: string; src: "vegvesen" | "tomtom"; sev?: number; delay?: number; len?: number; g?: number[][] };
const iso = (s: string) => s.replace(/([+-]\d\d)(\d\d)$/, "$1:$2");
function activeNow(p: any, now: number): boolean {
  const per = String(p.activePeriods || "");
  const rx = /\[([^,\]]+),([^\]]+)\]/g; let m: RegExpExecArray | null, any = false;
  while ((m = rx.exec(per))) { any = true; const a = Date.parse(iso(m[1])), b = Date.parse(iso(m[2])); if (a <= now && now <= b) return true; }
  if (any) return false;
  const a = Date.parse(iso(String(p.startTime || ""))), b = Date.parse(iso(String(p.endTime || "")));
  return (isNaN(a) || a <= now) && (isNaN(b) || now <= b);
}
function flat(x: any, out: number[][] = []): number[][] { if (Array.isArray(x)) { if (x.length >= 2 && typeof x[0] === "number" && typeof x[1] === "number") out.push(x as number[]); else for (const y of x) flat(y, out); } return out; }
function sample(coords: any, n: number): number[][] {
  const pts: number[][] = flat(coords), out: number[][] = [];
  const m = pts.length; if (!m) return out;
  const k = Math.min(n, m);
  for (let q = 0; q < k; q++) { const c = pts[k === 1 ? 0 : Math.round(q * (m - 1) / (k - 1))], x = +c[0].toFixed(5), y = +c[1].toFixed(5), l = out[out.length - 1]; if (!l || l[0] !== x || l[1] !== y) out.push([x, y]); }
  return out;
}
async function vegvesen(): Promise<Inc[]> {
  const pn = "situationId,isMainRecord,situationType,secondaryTypes,severity,description,locationDescription,startTime,endTime,activePeriods,roadNumber,coordinatesForDisplayLatitude,coordinatesForDisplayLongitude";
  const u = VV_URL + "?service=WFS&version=1.0.0&request=GetFeature&typeName=" + encodeURIComponent("datex_3_1:SituationSimple") + "&outputFormat=" + encodeURIComponent("application/json") + "&propertyName=" + pn + "&cql_filter=" + encodeURIComponent("activePeriodAtLastUpdate=1 OR numPeriods>0");
  const r = await fetch(u, { headers: { "User-Agent": UA, Accept: "application/json" }, signal: AbortSignal.timeout(40000) });
  if (!r.ok) throw new Error("vegvesen " + r.status);
  const j = await r.json(), now = Date.now(), by = new Map<string, any>();
  for (const f of j.features || []) {
    const p = f.properties || {}; if (!activeNow(p, now)) continue;
    const id = String(p.situationId || f.id), types = String(p.secondaryTypes || "").split(",").filter(Boolean);
    let g = by.get(id);
    if (!g) { g = { id, p, main: p, types: new Set<string>(), geom: null, closedRec: null }; by.set(id, g); }
    if (p.isMainRecord) { g.main = p; }
    types.forEach((t) => g.types.add(t));
    if (types.includes("roadClosed") || types.includes("closedPermanentlyForTheWinter")) { g.closedRec = p; g.geom = f.geometry; }
    else if (!g.geom && f.geometry) g.geomAny = f.geometry;
  }
  const out: Inc[] = [];
  for (const g of by.values()) {
    const p = g.closedRec || g.main, types: string[] = [...g.types];
    if (types.length && types.every((t) => SKIP_ONLY.has(t))) continue;
    const lat = Number(p.coordinatesForDisplayLatitude), lon = Number(p.coordinatesForDisplayLongitude); if (!isFinite(lat) || !isFinite(lon)) continue;
    const text = String(g.main.description || p.description || "").trim();
    const hasClosure = !!g.closedRec, partial = hasClosure && /gjelder for/i.test(String(g.closedRec.description || ""));
    const closed = hasClosure && !partial;
    const first = types.find((t) => KODE[t] && t !== "followDiversionSigns" && t !== "roadworks") || types.find((t) => KODE[t]);
    const label = hasClosure ? KODE[g.closedRec.secondaryTypes.split(",").find((t: string) => KODE[t])] ?? "Stengt vei" : (first ? KODE[first] : TYPE_NB[g.main.situationType] ?? "Trafikkmelding");
    const k = closed ? "closed" : types.includes("accident") ? "accident" : types.includes("ferry") ? "ferry" : /roadworks|laneClosures|narrowLanes|temporaryTrafficLights|blastingWork/.test(types.join(",")) || /Works/.test(g.main.situationType) ? "works" : /Weather|Environment|slippery|snowDrifts|badWeather/.test(types.join(",") + g.main.situationType) ? "weather" : "info";
    const item: Inc = { id: "vv-" + g.id, lat, lon, k, type: label, closed, partial: partial || undefined, text, loc: String(g.main.locationDescription || ""), road: String(g.main.roadNumber || ""), from: String(g.main.startTime || ""), until: String(g.main.endTime || ""), src: "vegvesen" };
    if (closed && g.geom && g.geom.coordinates) item.g = sample(g.geom.coordinates, 40);
    out.push(item);
  }
  out.sort((a, b) => Number(b.closed) - Number(a.closed));
  return out.slice(0, 1200);
}
const CW = 1.5, CH = 0.9;
const cellKey = (x: number, y: number) => x + "_" + y;
async function tomtomCell(key: string, cx: number, cy: number, ip: string): Promise<{ inc: Inc[]; note?: string }> {
  const ck = "tt:" + cellKey(cx, cy), c = await cacheGet(ck, TT_TTL);
  if (c) return { inc: c.body as Inc[] };
  const old = await cacheGet(ck, 0, true);
  const t = await take("tt-inc", ip, 30, TT_DAY_LIMIT);
  if (t !== "ok") return { inc: (old?.body as Inc[]) ?? [], note: "tomtom-" + t };
  const w = cx * CW, s = cy * CH, e = w + CW, n = s + CH; // maks 10 000 km² per forespørsel hos TomTom
  const fields = "{incidents{type,geometry{type,coordinates},properties{id,iconCategory,magnitudeOfDelay,events{description,iconCategory},startTime,endTime,from,to,length,delay,roadNumbers}}}";
  const u = "https://api.tomtom.com/traffic/services/5/incidentDetails?key=" + key + "&bbox=" + [w, s, e, n].join(",") + "&fields=" + encodeURIComponent(fields) + "&language=nb-NO&timeValidityFilter=present";
  try {
    const r = await fetch(u, { signal: AbortSignal.timeout(20000) });
    if (!r.ok) throw new Error("tomtom " + r.status + " " + (await r.text()).slice(0, 120));
    const j = await r.json(), out: Inc[] = [];
    for (const x of (j.incidents || []).slice(0, 600)) {
      const p = x.properties || {}, cs = x.geometry?.type === "Point" ? [x.geometry.coordinates] : (x.geometry?.coordinates || []); if (!cs.length) continue;
      const c0 = cs[Math.floor(cs.length / 2)], cat = p.iconCategory, ev = (p.events || [])[0] || {};
      const closed = cat === 8; if (cat === 0 && !ev.description) continue;
      const k = closed ? "closed" : cat === 1 ? "accident" : cat === 6 ? "jam" : cat === 9 ? "works" : cat === 7 ? "works" : [2, 3, 4, 5, 10, 11].includes(cat) ? "weather" : "info";
      const type = closed ? "Stengt vei" : ({ 1: "Ulykke", 2: "Tåke", 3: "Farlige forhold", 4: "Regn", 5: "Is", 6: "Kø", 7: "Stengt kjørefelt", 9: "Vegarbeid", 10: "Vind", 11: "Flom", 14: "Havarert kjøretøy" } as Record<number, string>)[cat] ?? "Trafikkmelding";
      const item: Inc = { id: "tt-" + p.id, lat: c0[1], lon: c0[0], k, type, closed, text: String(ev.description || "").trim(), loc: [p.from, p.to].filter(Boolean).join(" – "), road: (p.roadNumbers || []).join(", "), from: p.startTime, until: p.endTime, src: "tomtom", sev: p.magnitudeOfDelay, delay: p.delay, len: p.length };
      if (closed) item.g = sample(x.geometry.coordinates, 30);
      out.push(item);
    }
    await cachePut(ck, out); return { inc: out };
  } catch (e) { return { inc: (old?.body as Inc[]) ?? [], note: "tomtom-feil: " + scrub(e) }; }
}
Deno.serve(async (req) => {
  const origin = req.headers.get("origin") || "", C = cors(origin);
  const J = (b: unknown, s = 200, ex: Record<string, string> = {}) => new Response(JSON.stringify(b), { status: s, headers: { ...C, "Content-Type": "application/json", ...ex } });
  if (req.method === "OPTIONS") return new Response(null, { status: 204, headers: C });
  if (req.method !== "GET") return J({ error: "method" }, 405);
  const ip = await ipHash(req);
  if ((await take("traffic-get", ip, 240, 200000)) === "ip") return J({ error: "rate" }, 429);
  const notes: string[] = [], incidents: Inc[] = [], sources: Record<string, boolean> = { vegvesen: false, tomtom: false };
  // Statens vegvesen
  try {
    let c = await cacheGet("vv", VV_TTL);
    if (!c) {
      // Én henting om gangen: andre forespørsler får forrige kopi mens en henting pågår (unngår at flere instanser parser 6 MB samtidig)
      const lock = await cacheGet("vv:lock", 45e3); const old0 = await cacheGet("vv", 0, true);
      if (lock && old0) c = old0;
      else { await cachePut("vv:lock", { at: Date.now() });
      try { const d = await vegvesen(); await cachePut("vv", d); c = { body: d, age: 0 }; } catch (e) { const o = await cacheGet("vv", 0, true); if (o) c = o; notes.push("vegvesen-feil: " + scrub(e)); } }
    }
    if (c) { sources.vegvesen = true; incidents.push(...(c.body as Inc[])); }
  } catch (e) { notes.push("vegvesen: " + scrub(e)); }
  // TomTom (bare for området klienten ber om)
  const bb = (new URL(req.url).searchParams.get("bbox") || "").split(",").map(Number);
  const tkey = await secret("TOMTOM_API_KEY");
  if (tkey && bb.length === 4 && bb.every(isFinite)) {
    const x0 = Math.floor(Math.max(3, bb[0]) / CW), x1 = Math.floor(Math.min(32, bb[2]) / CW), y0 = Math.floor(Math.max(57, bb[1]) / CH), y1 = Math.floor(Math.min(72, bb[3]) / CH);
    const cells: [number, number][] = []; for (let x = x0; x <= x1; x++) for (let y = y0; y <= y1; y++) cells.push([x, y]);
    if (cells.length > 4) notes.push("tomtom: området er for stort"); else {
      for (const [x, y] of cells) { const r = await tomtomCell(tkey, x, y, ip); incidents.push(...r.inc); if (r.note) notes.push(r.note); if (r.inc.length || !r.note) sources.tomtom = true; }
    }
  }
  if (bb.length === 4 && bb.every(isFinite)) { const pad = 0.3; for (let i = incidents.length - 1; i >= 0; i--) { const x = incidents[i]; if (x.src === "vegvesen" && (x.lon < bb[0] - pad || x.lon > bb[2] + pad || x.lat < bb[1] - pad / 2 || x.lat > bb[3] + pad / 2)) incidents.splice(i, 1); } }
  const seen = new Set<string>(), uniq = incidents.filter((i) => !seen.has(i.id) && seen.add(i.id));
  return J({ enabled: sources.vegvesen || sources.tomtom, at: new Date().toISOString(), sources, incidents: uniq, notes: notes.length ? notes : undefined, credit: { vegvesen: "Kilde: Statens vegvesen", tomtom: "Kilde: TomTom" } }, 200, { "Cache-Control": "public, max-age=120" });
});
