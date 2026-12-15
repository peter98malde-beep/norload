// norload-media: profilbilder og firmalogoer i Supabase Storage (bucket norload-media, offentlig lesing).
// Appen har ingen ekte innlogging ennå. Derfor går opplasting via denne funksjonen (service role), med grenser:
//   bare JPEG/PNG, maks 200 kB, nøkkel maks 120 tegn, 20 opplastinger per time per IP, 300 per døgn totalt, og bare fra Norloads opphav.
// Begrensning: hvem som helst med appen kan bytte bildet til et navn/firma. Byttes til eierskap per bruker når BankID/Vipps er på plass.
import { createClient } from "npm:@supabase/supabase-js@2";
const URL0 = Deno.env.get("SUPABASE_URL")!, sb = createClient(URL0, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, { auth: { persistSession: false } });
const BUCKET = "norload-media", MAX = 200_000, PER_IP_H = 20, PER_DAY = 300;
const okOrigin = (o: string) => o === "https://peter98malde-beep.github.io" || o === "capacitor://localhost" || /^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(o);
const cors = (o: string) => ({ "Access-Control-Allow-Origin": okOrigin(o) ? o : "https://peter98malde-beep.github.io", "Vary": "Origin", "Access-Control-Allow-Methods": "GET, POST, OPTIONS", "Access-Control-Allow-Headers": "apikey, authorization, content-type, x-client-info", "Access-Control-Max-Age": "86400" });
const hex = (b: ArrayBuffer) => [...new Uint8Array(b)].map((x) => x.toString(16).padStart(2, "0")).join("");
const sha = async (s: string) => hex(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s)));
const pub = (p: string) => URL0 + "/storage/v1/object/public/" + BUCKET + "/" + p;
Deno.serve(async (req) => {
  const origin = req.headers.get("origin") || "", C = cors(origin), J = (b: unknown, s = 200, extra: Record<string, string> = {}) => new Response(JSON.stringify(b), { status: s, headers: { ...C, "Content-Type": "application/json", ...extra } });
  if (req.method === "OPTIONS") return new Response(null, { status: 204, headers: C });
  if (req.method === "GET") {
    const { data, error } = await sb.from("media_index").select("kind,key_hash,path,version").order("version", { ascending: false }).limit(2000);
    if (error) return J({ error: "index" }, 500);
    return J({ items: (data || []).map((r) => ({ k: r.kind, h: r.key_hash, url: pub(r.path), v: r.version })) }, 200, { "Cache-Control": "public, max-age=30" });
  }
  if (req.method !== "POST") return J({ error: "method" }, 405);
  if (!okOrigin(origin)) return J({ error: "origin" }, 403);
  let b: any; try { b = await req.json(); } catch { return J({ error: "json" }, 400); }
  const kind = b?.kind, key = typeof b?.key === "string" ? b.key.normalize("NFC").trim() : "";
  if (!["u", "o"].includes(kind) || !key || key.length > 120) return J({ error: "input" }, 400);
  const ip = req.headers.get("cf-connecting-ip") ?? (req.headers.get("x-forwarded-for") ?? "").split(",").pop()?.trim() ?? "ukjent";
  const ipH = (await sha("nl-media:" + ip)).slice(0, 32);
  const hourAgo = new Date(Date.now() - 3600e3).toISOString(), dayAgo = new Date(Date.now() - 864e5).toISOString();
  const [{ count: nIp }, { count: nDay }] = await Promise.all([
    sb.from("media_log").select("id", { count: "exact", head: true }).eq("ip_hash", ipH).gte("created_at", hourAgo),
    sb.from("media_log").select("id", { count: "exact", head: true }).gte("created_at", dayAgo),
  ]);
  if ((nIp ?? 0) >= PER_IP_H || (nDay ?? 0) >= PER_DAY) return J({ error: "rate", reply: "For mange opplastinger. Prøv igjen senere." }, 429);
  const h = (await sha(kind + ":" + key.toLowerCase())).slice(0, 32);
  const { data: old } = await sb.from("media_index").select("path").eq("kind", kind).eq("key_hash", h).maybeSingle();
  await sb.from("media_log").insert({ ip_hash: ipH, kind });
  if (b?.delete === true) {
    if (old?.path) await sb.storage.from(BUCKET).remove([old.path]);
    await sb.from("media_index").delete().eq("kind", kind).eq("key_hash", h);
    return J({ ok: true, h, deleted: true });
  }
  const m = /^data:image\/(jpeg|png);base64,([A-Za-z0-9+/=]+)$/.exec(String(b?.data || ""));
  if (!m) return J({ error: "type" }, 415);
  let bytes: Uint8Array; try { bytes = Uint8Array.from(atob(m[2]), (c) => c.charCodeAt(0)); } catch { return J({ error: "base64" }, 400); }
  const jpeg = bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff, png = bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47;
  if (bytes.length > MAX) return J({ error: "size", reply: "Bildet er for stort." }, 413);
  if (!(jpeg && m[1] === "jpeg") && !(png && m[1] === "png")) return J({ error: "type" }, 415);
  const version = Date.now(), path = kind + "/" + h + "-" + version + (png ? ".png" : ".jpg");
  const up = await sb.storage.from(BUCKET).upload(path, bytes, { contentType: png ? "image/png" : "image/jpeg", cacheControl: "31536000", upsert: false });
  if (up.error) return J({ error: "upload" }, 500);
  const ins = await sb.from("media_index").upsert({ kind, key_hash: h, path, version, updated_at: new Date().toISOString() });
  if (ins.error) { await sb.storage.from(BUCKET).remove([path]); return J({ error: "index" }, 500); }
  if (old?.path && old.path !== path) await sb.storage.from(BUCKET).remove([old.path]);
  return J({ ok: true, h, url: pub(path), v: version });
});
