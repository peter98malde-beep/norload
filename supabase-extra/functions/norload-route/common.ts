import { createClient } from "npm:@supabase/supabase-js@2";
export const sb = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, { auth: { persistSession: false } });
export const okOrigin = (o: string) => o === "https://peter98malde-beep.github.io" || o === "capacitor://localhost" || o === "https://localhost" || /^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(o);
export const cors = (o: string) => ({ "Access-Control-Allow-Origin": okOrigin(o) ? o : "https://peter98malde-beep.github.io", "Vary": "Origin", "Access-Control-Allow-Methods": "GET, POST, OPTIONS", "Access-Control-Allow-Headers": "apikey, authorization, content-type, x-client-info", "Access-Control-Max-Age": "86400" });
const hex = (b: ArrayBuffer) => [...new Uint8Array(b)].map((x) => x.toString(16).padStart(2, "0")).join("");
export const sha = async (s: string) => hex(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s)));
export async function ipHash(req: Request) { const ip = req.headers.get("cf-connecting-ip") ?? (req.headers.get("x-forwarded-for") ?? "").split(",")[0].trim() ?? "ukjent"; return (await sha("nl-ip:" + ip)).slice(0, 32); }
// Nøkkelen ligger kryptert i Supabase Vault og leses bare med service role via public.norload_get_secret().
let KEYS: Record<string, string> = {};
export async function secret(name: string): Promise<string | null> {
  if (KEYS[name]) return KEYS[name];
  const { data, error } = await sb.rpc("norload_get_secret", { secret_name: name });
  if (error || !data) return null; KEYS[name] = data as string; return KEYS[name];
}
export const scrub = (e: unknown) => String(e instanceof Error ? e.message : e).replace(/key=[^&\s"')]+/g, "key=***").slice(0, 200);
export async function cacheGet(k: string, ttlMs: number, allowStale = false) {
  const { data } = await sb.from("traffic_cache").select("body,fetched_at").eq("k", k).maybeSingle();
  if (!data) return null; const age = Date.now() - new Date(data.fetched_at).getTime();
  return allowStale || age < ttlMs ? { body: data.body, age } : null;
}
export async function cachePut(k: string, body: unknown) { await sb.from("traffic_cache").upsert({ k, body, fetched_at: new Date().toISOString() }); }
export async function take(api: string, ip: string, ipLimit: number, dayLimit: number): Promise<string> {
  const { data, error } = await sb.rpc("norload_budget_take", { p_api: api, p_ip: ip, p_ip_limit: ipLimit, p_day_limit: dayLimit });
  return error ? "err" : (data as string);
}
