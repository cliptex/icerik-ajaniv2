-- 0015 (v2): Bağımsız short serileri, YouTube trend raporları, kanal hakkı (max_channels)

-- ───────────── shorts: uzun videodan türeyen + bağımsız seri ─────────────
alter table shorts alter column script_id drop not null;
alter table shorts alter column topic_id  drop not null;
alter table shorts add column if not exists channel_id  uuid references channels(id) on delete cascade;
alter table shorts add column if not exists kind        text not null default 'derived';
alter table shorts add column if not exists series      text;                          -- ör. hadis, ayet, cuma, gizem, tarihte-bugun
alter table shorts add column if not exists occasion    text;                          -- ör. cuma, berat-kandili
alter table shorts add column if not exists for_date    date;                          -- hangi gün yayınlanacak (İstanbul)
alter table shorts add column if not exists source_ref  jsonb not null default '{}';   -- {label, collection, number, narrator, url}
alter table shorts add column if not exists entities    text[] not null default '{}';  -- gerçek fotoğraf aranacak yer/eser adları
alter table shorts add column if not exists mood        text;
alter table shorts add column if not exists checks      jsonb not null default '{}';   -- doğrulama + risk ajanı sonucu
alter table shorts add column if not exists notes       text;
alter table shorts add column if not exists auto_errors int  not null default 0;
alter table shorts add column if not exists ready_at    timestamptz;
alter table shorts add column if not exists uploaded_at timestamptz;
alter table shorts add column if not exists updated_at  timestamptz not null default now();

alter table shorts drop constraint if exists shorts_kind_check;
alter table shorts add constraint shorts_kind_check check (kind in ('derived', 'standalone'));
alter table shorts drop constraint if exists shorts_status_check;
alter table shorts add constraint shorts_status_check
  check (status in ('draft', 'approved', 'rejected', 'verified', 'ready', 'uploaded'));

-- Türeyen short'un kanalı senaryodan gelir
update shorts s set channel_id = sc.channel_id from scripts sc where s.script_id = sc.id and s.channel_id is null;

alter table shorts drop constraint if exists shorts_target_check;
alter table shorts add constraint shorts_target_check check (
  (kind = 'derived' and script_id is not null) or (kind = 'standalone' and channel_id is not null)
);

create index if not exists shorts_standalone_idx on shorts(channel_id, status, for_date) where kind = 'standalone';
create index if not exists shorts_script_idx on shorts(script_id);

drop trigger if exists shorts_updated_at on shorts;
create trigger shorts_updated_at before update on shorts
for each row execute function set_updated_at();

create or replace function public.shorts_ready_at() returns trigger language plpgsql set search_path = public as $$
begin
  if new.status = 'ready' and (old.status is distinct from 'ready') then new.ready_at := now(); end if;
  return new;
end $$;
drop trigger if exists trg_shorts_ready_at on shorts;
create trigger trg_shorts_ready_at before update on shorts for each row execute function public.shorts_ready_at();

-- Ajan kayıtlarında short bağlantısı
alter table agent_runs add column if not exists short_id uuid references shorts(id) on delete set null;

-- ───────────── trend raporları (YouTube Data API + trend ajanı) ─────────────
create table if not exists trend_reports (
  id          uuid primary key default gen_random_uuid(),
  channel_id  uuid not null references channels(id) on delete cascade,
  format      text not null check (format in ('long', 'short')),
  queries     text[] not null default '{}',
  videos      jsonb not null default '[]',  -- [{id, title, channel, views, views_per_day, duration_sec, published_at}]
  insights    jsonb not null default '{}',  -- trend ajanının çıkardığı kalıplar
  created_at  timestamptz not null default now()
);
create index if not exists trend_reports_channel_idx on trend_reports(channel_id, format, created_at desc);
alter table trend_reports enable row level security;

-- ───────────── kanal hakkı: şimdilik 2, Ayarlar'dan yükseltilebilir ─────────────
insert into app_settings (key, value) values ('max_channels', '2'::jsonb) on conflict (key) do nothing;
