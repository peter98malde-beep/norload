-- Profilbilder og firmalogoer (Norload). Offentlig lesing av bildene, skriving bare via Edge Function norload-media (service role).
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('norload-media', 'norload-media', true, 262144, array['image/jpeg', 'image/png'])
on conflict (id) do update set public = true, file_size_limit = 262144, allowed_mime_types = array['image/jpeg', 'image/png'];
create table if not exists public.media_index (
  kind text not null check (kind in ('u', 'o')),
  key_hash text not null check (key_hash ~ '^[0-9a-f]{32}$'),
  path text not null check (length(path) < 120),
  version bigint not null,
  updated_at timestamptz not null default now(),
  primary key (kind, key_hash)
);
create table if not exists public.media_log (
  id bigserial primary key,
  ip_hash text not null,
  kind text not null,
  created_at timestamptz not null default now()
);
create index if not exists media_log_ip_time on public.media_log (ip_hash, created_at);
create index if not exists media_log_time on public.media_log (created_at);
alter table public.media_index enable row level security;
alter table public.media_log enable row level security;
revoke all on public.media_index, public.media_log from anon, authenticated;
