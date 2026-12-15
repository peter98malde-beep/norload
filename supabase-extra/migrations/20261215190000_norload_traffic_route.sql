-- Norload: hemmeligheter, hurtiglager og budsjett for norload-traffic / norload-route. Ingen nøkler i denne filen.
-- TomTom-nøkkelen ligger i Supabase Vault (vault.secrets, navn TOMTOM_API_KEY). Den leses bare av Edge Functions med service role via public.norload_get_secret().
create or replace function public.norload_get_secret(secret_name text)
returns text language sql security definer set search_path = '' as $$
  select decrypted_secret from vault.decrypted_secrets where name = secret_name limit 1;
$$;
revoke all on function public.norload_get_secret(text) from public, anon, authenticated;
grant execute on function public.norload_get_secret(text) to service_role;
create table if not exists public.traffic_cache (k text primary key, body jsonb not null, fetched_at timestamptz not null default now());
create table if not exists public.api_budget (day date not null, api text not null, n int not null default 0, primary key (day, api));
create table if not exists public.api_rate (ip_hash text not null, api text not null, window_start timestamptz not null, n int not null default 1, primary key (ip_hash, api, window_start));
alter table public.traffic_cache enable row level security;
alter table public.api_budget enable row level security;
alter table public.api_rate enable row level security;
revoke all on public.traffic_cache, public.api_budget, public.api_rate from anon, authenticated;
create or replace function public.norload_budget_take(p_api text, p_ip text, p_ip_limit int, p_day_limit int)
returns text language plpgsql security definer set search_path = '' as $$
declare w timestamptz := date_trunc('hour', now()); d int; i int;
begin
  insert into public.api_budget(day, api, n) values (current_date, p_api, 0) on conflict do nothing;
  select n into d from public.api_budget where day = current_date and api = p_api for update;
  if d >= p_day_limit then return 'day'; end if;
  insert into public.api_rate(ip_hash, api, window_start, n) values (p_ip, p_api, w, 0) on conflict do nothing;
  select n into i from public.api_rate where ip_hash = p_ip and api = p_api and window_start = w for update;
  if i >= p_ip_limit then return 'ip'; end if;
  update public.api_rate set n = n + 1 where ip_hash = p_ip and api = p_api and window_start = w;
  update public.api_budget set n = n + 1 where day = current_date and api = p_api;
  delete from public.api_rate where window_start < now() - interval '3 hours';
  return 'ok';
end $$;
revoke all on function public.norload_budget_take(text, text, int, int) from public, anon, authenticated;
grant execute on function public.norload_budget_take(text, text, int, int) to service_role;
grant select, insert, update, delete on public.traffic_cache, public.api_budget, public.api_rate to service_role;
