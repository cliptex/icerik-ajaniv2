-- 0021 (v3): Sessiz kanallar — uzun ambiyans videoları, onlardan türeyen shortlar ve yazılı shortlar.
-- Seslendirme yok; ses kodla üretilir / CC0 kayıtlardan karışır. Büyük videolar Supabase'e değil doğrudan YouTube'a yüklenir.
create table if not exists productions (
  id           uuid primary key default gen_random_uuid(),
  channel_id   uuid not null references channels(id) on delete cascade,
  parent_id    uuid references productions(id) on delete cascade,     -- ambiyans videosundan türeyen short
  kind         text not null check (kind in ('ambient', 'ambient_short', 'text_short')),
  status       text not null default 'queued'
               check (status in ('queued', 'rendering', 'rendered', 'uploaded', 'failed', 'rejected')),
  title        text not null,
  plan         jsonb not null default '{}',   -- sahne, ses katmanları, görüntü sorguları / yazı satırları
  seo          jsonb not null default '{}',   -- {title, description, tags}
  duration_sec int,
  for_date     date,
  publish_at   timestamptz,                   -- YouTube'da planlı yayın zamanı
  video_path   text,                          -- yalnızca küçük dosyalar (yazılı short) Supabase'e konur
  thumb_path   text,
  youtube_id   text,
  error        text,
  attempts     int not null default 0,
  created_at   timestamptz not null default now(),
  updated_at   timestamptz not null default now()
);
create index if not exists productions_queue_idx on productions(status, created_at);
create index if not exists productions_channel_idx on productions(channel_id, for_date, kind);
alter table productions enable row level security;
grant select, insert, update, delete on productions to service_role;

drop trigger if exists productions_updated_at on productions;
create trigger productions_updated_at before update on productions for each row execute function set_updated_at();

-- İşçi bir üretimi kapar: önce hızlı yazılı shortlar, sonra uzun ambiyans; takılı (3 saatten eski) işler geri döner
create or replace function public.claim_production() returns setof productions
language sql security definer set search_path = public as $$
  update productions set status = 'rendering', attempts = attempts + 1, updated_at = now()
  where id = (
    select id from productions
    where kind <> 'ambient_short'
      and attempts < 3
      and (status = 'queued' or (status = 'rendering' and updated_at < now() - interval '3 hours'))
      and coalesce((select (value)::text = 'true' from app_settings where key = 'worker_pause'), false) = false
    order by case kind when 'text_short' then 0 else 1 end, created_at
    for update skip locked
    limit 1
  )
  returning *;
$$;
revoke execute on function public.claim_production() from public, anon, authenticated;
grant execute on function public.claim_production() to service_role;

-- YouTube hesabı: kanal başına yenileme anahtarı (yalnızca sunucu okur)
alter table youtube_accounts add column if not exists scopes text;
alter table youtube_accounts add column if not exists updated_at timestamptz not null default now();
grant select, insert, update, delete on youtube_accounts to service_role;

insert into app_settings (key, value) values ('max_channels', '5'::jsonb)
on conflict (key) do update set value = '5'::jsonb where (app_settings.value)::text::int < 5;

-- YouTube API denetimi geçilene kadar uzun videolar Google Drive'a konur
alter table productions add column if not exists drive_file_id text;
alter table productions add column if not exists drive_link text;
