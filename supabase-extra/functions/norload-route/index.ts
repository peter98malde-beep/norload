// norload-route: kjørerute for lastebil/varebil med live trafikk via TomTom Routing API (nøkkelen ligger i Supabase Vault).
// POST { a:[lat,lon], b:[lat,lon], cls, avoid?: [[w,s,e,n], ...] }  ->  { km, min, noTrafficMin, delayMin, pts, ferry, src:'tomtom' }
// Vern mot misbruk: bare Norloads opphav, per-IP-grense, døgnbudsjett (under gratiskvoten), 10 min lager per rute.
import { sb, cors, okOrigin, ipHash, secret, scrub, cacheGet, cachePut, take, sha } from "./common.ts";
const DAY_LIMIT = 450, IP_LIMIT = 40, TTL = 10 * 60e3; // 450/døgn ~ 13 500 i måneden, under 20 000 gratis
const VEH: Record<string, { w: number; ax: number; l: number; wd: number; h: number; v: number; bike?: boolean }> = {
  varebil: { w: 3500, ax: 2000, l: 6, wd: 2.0, h: 2.6, v: 90 }, elvarebil: { w: 3500, ax: 2000, l: 6, wd: 2.0, h: 2.6, v: 90 },
  lastebil: { w: 18000, ax: 9000, l: 10, wd: 2.55, h: 3.8, v: 80 }, trekkvogn: { w: 40000, ax: 10000, l: 16.5, wd: 2.55, h: 4.0, v: 80 }, elsykkel: { w: 0, ax: 0, l: 0, wd: 0, h: 0, v: 25, bike: true },
};
const inNo = (p: unknown) => Array.isArray(p) && p.length === 2 && p.every((x) => typeof x === "number" && isFinite(x)) && p[0] > 57 && p[0] < 72 && p[1] > 3 && p[1] < 32;
const R = (x: number) => Math.round(x * 1e4) / 1e4;
function thin(pts: number[][], n = 400) { if (pts.length <= n) return pts; const k = Math.ceil(pts.length / n); return pts.filter((_, i) => i % k === 0 || i === pts.length - 1); }
Deno.serve(async (req) => {
  const origin = req.headers.get("origin") || "", C = cors(origin);
  const J = (b: unknown, s = 200) => new Response(JSON.stringify(b), { status: s, headers: { ...C, "Content-Type": "application/json" } });
  if (req.method === "OPTIONS") return new Response(null, { status: 204, headers: C });
  if (req.method !== "POST") return J({ error: "method" }, 405);
  if (!okOrigin(origin)) return J({ error: "origin" }, 403);
  let b: any; try { b = await req.json(); } catch { return J({ error: "json" }, 400); }
  const cls = VEH[b?.cls] ? b.cls : "varebil", V = VEH[cls];
  if (!inNo(b?.a) || !inNo(b?.b)) return J({ error: "input" }, 400);
  const avoid: number[][] = (Array.isArray(b.avoid) ? b.avoid : []).slice(0, 8).filter((r: unknown) => Array.isArray(r) && r.length === 4 && r.every((x) => typeof x === "number" && isFinite(x)));
  { const k = Math.PI / 180, dl = (b.b[0] - b.a[0]) * k, dn = (b.b[1] - b.a[1]) * k, h = Math.sin(dl / 2) ** 2 + Math.cos(b.a[0] * k) * Math.cos(b.b[0] * k) * Math.sin(dn / 2) ** 2; if (12742 * Math.asin(Math.sqrt(h)) > 1300) return J({ error: "for lang rute" }, 400); } // maks 1 300 km luftlinje
  const key = "rt:" + (await sha([R(b.a[0]), R(b.a[1]), R(b.b[0]), R(b.b[1]), cls, avoid.map((r) => r.map(R).join(",")).join(";")].join("|"))).slice(0, 40);
  const hit = await cacheGet(key, TTL);
  if (hit) return J({ ...(hit.body as object), cached: true });
  const ip = await ipHash(req), t = await take("tt-route", ip, IP_LIMIT, DAY_LIMIT);
  if (t !== "ok") return J({ error: t === "day" ? "budsjett" : "rate" }, 429);
  const tk = await secret("TOMTOM_API_KEY"); if (!tk) return J({ error: "ikke konfigurert" }, 503);
  const q = new URLSearchParams({ key: tk, traffic: V.bike ? "false" : "true", computeTravelTimeFor: "all", routeType: "fastest", sectionType: "ferry", travelMode: V.bike ? "bicycle" : "truck" });
  if (!V.bike) { q.set("vehicleCommercial", "true"); q.set("vehicleWeight", String(V.w)); q.set("vehicleAxleWeight", String(V.ax)); q.set("vehicleLength", String(V.l)); q.set("vehicleWidth", String(V.wd)); q.set("vehicleHeight", String(V.h)); q.set("vehicleMaxSpeed", String(V.v)); }
  const url = "https://api.tomtom.com/routing/1/calculateRoute/" + b.a[0] + "," + b.a[1] + ":" + b.b[0] + "," + b.b[1] + "/json?" + q.toString();
  try {
    const body = avoid.length ? JSON.stringify({ avoidAreas: { rectangles: avoid.map(([w, s, e, n]) => ({ southWestCorner: { latitude: s, longitude: w }, northEastCorner: { latitude: n, longitude: e } })) } }) : undefined;
    const r = await fetch(url, { method: body ? "POST" : "GET", headers: body ? { "Content-Type": "application/json" } : {}, body, signal: AbortSignal.timeout(20000) });
    if (!r.ok) { const tx = (await r.text()).slice(0, 200); return J({ error: "tomtom", status: r.status, detail: scrub(tx) }, 502); }
    const j = await r.json(), rt = j.routes?.[0]; if (!rt) return J({ error: "ingen rute" }, 404);
    const s = rt.summary, pts = thin((rt.legs || []).flatMap((l: any) => l.points.map((p: any) => [R(p.latitude * 1) , R(p.longitude * 1)])));
    const out = { ok: true, src: "tomtom", km: s.lengthInMeters / 1000, min: s.travelTimeInSeconds / 60, noTrafficMin: (s.noTrafficTravelTimeInSeconds ?? s.travelTimeInSeconds) / 60, delayMin: (s.trafficDelayInSeconds ?? 0) / 60, pts, ferry: (rt.sections || []).some((x: any) => x.sectionType === "FERRY" || x.sectionType === "ferry"), at: new Date().toISOString() };
    await cachePut(key, out);
    return J(out);
  } catch (e) { return J({ error: "tomtom", detail: scrub(e) }, 502); }
});
