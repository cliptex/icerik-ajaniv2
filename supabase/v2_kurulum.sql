-- İçerik Ajanı v2 — tek seferlik kurulum. Supabase → SQL Editor → hepsini yapıştır → Run.
-- supabase/migrations dosyalarının sırayla birleşimidir.

-- ════════ 0001_init.sql ════════
-- İçerik Ajanı Paneli — Supabase şeması
-- Supabase SQL Editor'de bir kez çalıştırın.

create extension if not exists "pgcrypto";

-- ───────────────────────── channels ─────────────────────────
-- Ajan promptlarındaki {{channel.*}} alanları buradan dolar.
create table if not exists channels (
  id                 uuid primary key default gen_random_uuid(),
  slug               text unique not null,
  name               text not null,
  niche              text not null,                 -- ör. "Futbol ve spor yorum"
  language           text not null default 'tr',
  audience           text,                          -- hedef izleyici
  tone               text,                          -- anlatım tonu
  target_length_min  int  not null default 8,       -- uzun video hedef süresi (dk)
  banned_topics      text[] not null default '{}',  -- girilmeyecek konular
  preferred_sources  text[] not null default '{}',  -- öncelikli kaynak domainleri
  settings           jsonb not null default '{}',   -- serbest ek ayarlar
  created_at         timestamptz not null default now()
);

-- ───────────────────────── topics ─────────────────────────
create table if not exists topics (
  id          uuid primary key default gen_random_uuid(),
  channel_id  uuid not null references channels(id) on delete cascade,
  title       text not null,
  angle       text,                 -- videonun bakış açısı
  summary     text,
  why_now     text,                 -- neden şimdi / güncellik
  score       numeric(4,1),         -- research ajanının 0-10 puanı
  sources     jsonb not null default '[]',
  status      text not null default 'pending'
              check (status in ('pending','approved','rejected','verified','scripted','published')),
  notes       text,
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now()
);
create index if not exists topics_channel_status_idx on topics(channel_id, status, created_at desc);

-- ───────────────────────── claims ─────────────────────────
create table if not exists claims (
  id          uuid primary key default gen_random_uuid(),
  topic_id    uuid not null references topics(id) on delete cascade,
  claim       text not null,
  verdict     text not null
              check (verdict in ('verified','disputed','false','unverifiable')),
  confidence  numeric(3,2),         -- 0.00 - 1.00
  evidence    text,
  sources     jsonb not null default '[]',
  created_at  timestamptz not null default now()
);
create index if not exists claims_topic_idx on claims(topic_id);

-- ───────────────────────── scripts ─────────────────────────
create table if not exists scripts (
  id                uuid primary key default gen_random_uuid(),
  topic_id          uuid not null references topics(id) on delete cascade,
  channel_id        uuid not null references channels(id) on delete cascade,
  version           int  not null default 1,
  title             text not null,
  hook              text,
  sections          jsonb not null default '[]',   -- [{heading, text, visual_notes}]
  full_text         text not null,
  word_count        int,
  est_duration_sec  int,
  status            text not null default 'draft'
                    check (status in ('draft','approved','rejected')),
  created_at        timestamptz not null default now()
);
create index if not exists scripts_topic_idx on scripts(topic_id, version desc);

-- ───────────────────────── shorts ─────────────────────────
create table if not exists shorts (
  id            uuid primary key default gen_random_uuid(),
  script_id     uuid not null references scripts(id) on delete cascade,
  topic_id      uuid not null references topics(id) on delete cascade,
  title         text not null,
  hook          text,
  text          text not null,
  duration_sec  int,
  status        text not null default 'draft'
                check (status in ('draft','approved','rejected')),
  created_at    timestamptz not null default now()
);

-- ───────────────────────── publish_queue ─────────────────────────
create table if not exists publish_queue (
  id            uuid primary key default gen_random_uuid(),
  channel_id    uuid not null references channels(id) on delete cascade,
  topic_id      uuid references topics(id) on delete set null,
  script_id     uuid references scripts(id) on delete set null,
  short_id      uuid references shorts(id) on delete set null,
  platform      text not null check (platform in ('youtube','youtube_shorts','facebook')),
  title         text,
  description   text,
  tags          text[] not null default '{}',
  seo           jsonb not null default '{}',
  risk          jsonb not null default '{}',
  scheduled_at  timestamptz,
  status        text not null default 'queued'
                check (status in ('queued','published','failed','cancelled')),
  created_at    timestamptz not null default now()
);

-- updated_at tetikleyicisi
create or replace function set_updated_at() returns trigger
language plpgsql set search_path = public as $$
begin new.updated_at = now(); return new; end; $$;

drop trigger if exists topics_updated_at on topics;
create trigger topics_updated_at before update on topics
for each row execute function set_updated_at();

-- RLS açık, politika yok → anon/public erişemez. Uygulama service role ile sunucudan bağlanır.
alter table channels      enable row level security;
alter table topics        enable row level security;
alter table claims        enable row level security;
alter table scripts       enable row level security;
alter table shorts        enable row level security;
alter table publish_queue enable row level security;

-- Kanallar 0016_v2_seed_channels.sql ile eklenir.

-- ════════ 0002_media_pipeline.sql ════════
-- 0002: Ses kaydı, görsel plan, render ve YouTube yayın hattı

-- Senaryo ek alanları
alter table scripts add column if not exists visual_plan jsonb not null default '[]';  -- visuals ajanı
alter table scripts add column if not exists seo  jsonb not null default '{}';          -- seo ajanı
alter table scripts add column if not exists risk jsonb not null default '{}';          -- risk ajanı

-- Shorts ek alanları
alter table shorts add column if not exists audio_path text;
alter table shorts add column if not exists audio_source text check (audio_source in ('recorded','tts'));
alter table shorts add column if not exists seo  jsonb not null default '{}';
alter table shorts add column if not exists broll_queries text[] not null default '{}';

-- Bölüm bölüm ses kayıtları (senin sesin ya da klon TTS)
create table if not exists voice_takes (
  id            uuid primary key default gen_random_uuid(),
  script_id     uuid not null references scripts(id) on delete cascade,
  section_index int  not null,          -- -1 = hook, 0..n = sections
  audio_path    text not null,          -- storage: media/<path>
  source        text not null default 'recorded' check (source in ('recorded','tts')),
  duration_sec  numeric(7,2),
  created_at    timestamptz not null default now(),
  unique (script_id, section_index)
);

-- Render işleri (GitHub Actions worker işler)
create table if not exists render_jobs (
  id             uuid primary key default gen_random_uuid(),
  kind           text not null check (kind in ('long','short')),
  script_id      uuid references scripts(id) on delete cascade,
  short_id       uuid references shorts(id) on delete cascade,
  status         text not null default 'queued'
                 check (status in ('queued','rendering','done','failed')),
  video_path     text,
  thumbnail_path text,
  duration_sec   numeric(8,2),
  error          text,
  attempts       int not null default 0,
  created_at     timestamptz not null default now(),
  updated_at     timestamptz not null default now(),
  check (script_id is not null or short_id is not null)
);
create index if not exists render_jobs_status_idx on render_jobs(status, created_at);

drop trigger if exists render_jobs_updated_at on render_jobs;
create trigger render_jobs_updated_at before update on render_jobs
for each row execute function set_updated_at();

-- Kanal başına YouTube OAuth bağlantısı
create table if not exists youtube_accounts (
  channel_id          uuid primary key references channels(id) on delete cascade,
  youtube_channel_id  text,
  youtube_title       text,
  refresh_token       text not null,
  created_at          timestamptz not null default now()
);

-- Yayın kuyruğu ek alanları
alter table publish_queue add column if not exists render_job_id uuid references render_jobs(id) on delete set null;
alter table publish_queue add column if not exists youtube_video_id text;
alter table publish_queue add column if not exists privacy text not null default 'private'
  check (privacy in ('private','unlisted','public'));
alter table publish_queue add column if not exists error text;

-- Ajan çalıştırma kaydı (maliyet/hata takibi)
create table if not exists agent_runs (
  id          uuid primary key default gen_random_uuid(),
  agent       text not null,
  topic_id    uuid references topics(id) on delete set null,
  ok          boolean not null,
  usage       jsonb not null default '{}',
  error       text,
  duration_ms int,
  created_at  timestamptz not null default now()
);

alter table voice_takes      enable row level security;
alter table render_jobs      enable row level security;
alter table youtube_accounts enable row level security;
alter table agent_runs       enable row level security;

-- Atomik iş alma: worker birden fazla çalışsa da aynı işi iki kez almaz
create or replace function claim_render_job() returns setof render_jobs
language sql security definer set search_path = public as $$
  update render_jobs set status = 'rendering', attempts = attempts + 1
  where id = (
    select id from render_jobs
    where status = 'queued' and attempts < 3
    order by created_at
    for update skip locked
    limit 1
  )
  returning *;
$$;
revoke execute on function claim_render_job() from public, anon, authenticated;

-- Özel (private) medya bucket'ı: ses kayıtları + videolar
insert into storage.buckets (id, name, public, file_size_limit)
values ('media', 'media', false, 2147483648)
on conflict (id) do nothing;

-- ════════ 0003_autopilot.sql ════════
-- 0003: Otomatik pilot — 'ready' durumu, onay zamanı, hata sayacı
alter table topics drop constraint if exists topics_status_check;
alter table topics add constraint topics_status_check
  check (status in ('pending','approved','rejected','verified','scripted','ready','published'));
alter table topics add column if not exists approved_at timestamptz;
alter table topics add column if not exists auto_errors int not null default 0;

create or replace function set_approved_at() returns trigger
language plpgsql set search_path = public as $$
begin
  if new.status = 'approved' and (old.status is distinct from 'approved') and new.approved_at is null then
    new.approved_at = now();
  end if;
  return new;
end; $$;

drop trigger if exists topics_approved_at on topics;
create trigger topics_approved_at before update on topics
for each row execute function set_approved_at();

update topics set approved_at = updated_at where status = 'approved' and approved_at is null;

-- ════════ 0004_autopilot_lock_and_channels.sql ════════
-- 0004: otomatik pilot kilidi/günlüğü + Türkiye Gündemi ve Dizi & Film kanalları
-- (Supabase'e uygulandı; kanal ekleme kısmı için bkz. Supabase migration geçmişi)
create table if not exists autopilot_state (
  id           int primary key default 1 check (id = 1),
  locked_until timestamptz,
  running      text,
  log          jsonb not null default '[]',
  updated_at   timestamptz not null default now()
);
insert into autopilot_state (id) values (1) on conflict do nothing;
alter table autopilot_state enable row level security;

create or replace function autopilot_lock(ttl_seconds int) returns boolean
language plpgsql security definer set search_path = public as $$
declare ok boolean;
begin
  update autopilot_state set locked_until = now() + make_interval(secs => ttl_seconds), running = null, updated_at = now()
  where id = 1 and (locked_until is null or locked_until < now())
  returning true into ok;
  return coalesce(ok, false);
end; $$;
revoke execute on function autopilot_lock(int) from public, anon, authenticated;

create or replace function autopilot_unlock(entry jsonb) returns void
language sql security definer set search_path = public as $$
  update autopilot_state
  set locked_until = null, running = null, updated_at = now(),
      log = (select coalesce(jsonb_agg(e), '[]') from (
               select e from jsonb_array_elements(log || jsonb_build_array(entry)) e
               offset greatest(jsonb_array_length(log) + 1 - 50, 0)) x)
  where id = 1;
$$;
revoke execute on function autopilot_unlock(jsonb) from public, anon, authenticated;

-- ════════ 0005_voice_clone.sql ════════
-- 0005: Ses klonu (Chatterbox, worker'da) ve otomatik seslendirme işleri
alter table voice_takes drop constraint if exists voice_takes_source_check;
alter table voice_takes add constraint voice_takes_source_check check (source in ('recorded','tts','clone'));
alter table shorts drop constraint if exists shorts_audio_source_check;
alter table shorts add constraint shorts_audio_source_check check (audio_source in ('recorded','tts','clone'));
alter table render_jobs drop constraint if exists render_jobs_kind_check;
alter table render_jobs add constraint render_jobs_kind_check check (kind in ('long','short','voice'));
create table if not exists app_settings (
  key        text primary key,
  value      jsonb not null default '{}',
  updated_at timestamptz not null default now()
);
alter table app_settings enable row level security;

-- ════════ 0006_voice_test_jobs.sql ════════
-- 0006: Ses profili deneme işi: script_id/short_id olmadan 'voice' işine izin ver
alter table render_jobs drop constraint if exists render_jobs_check;
alter table render_jobs add constraint render_jobs_target_check
  check (kind = 'voice' or script_id is not null or short_id is not null);

-- ════════ 0007_unique_script_version.sql ════════
-- 0007: Aynı konu için aynı versiyon iki kez kaydedilemez (Next 14 fetch önbelleği kaynaklı döngüye karşı koruma)
create unique index if not exists scripts_topic_version_uniq on scripts(topic_id, version);
-- Aynı hedef için aynı anda birden fazla bekleyen/çalışan iş olmasın
create unique index if not exists render_jobs_active_uniq
  on render_jobs(kind, coalesce(script_id, '00000000-0000-0000-0000-000000000000'::uuid), coalesce(short_id, '00000000-0000-0000-0000-000000000000'::uuid))
  where status in ('queued','rendering');

-- ════════ 0008_autopilot_pg_cron.sql ════════
-- 0008: GitHub Actions yerine Supabase pg_cron + pg_net ile otomatik pilotu 30 dk'da bir dürt.
-- CRON_SECRET, Supabase Vault'ta 'autopilot_cron_secret' adıyla saklanır (repoya yazılmaz):
--   select vault.create_secret('<CRON_SECRET>', 'autopilot_cron_secret', 'Vercel /api/cron/advance Bearer token');
create extension if not exists pg_net;
create extension if not exists pg_cron;

create or replace function public.autopilot_tick() returns bigint
language plpgsql security definer set search_path = public, extensions as $$
declare req bigint;
begin
  select net.http_get(
    url := 'https://icerik-ajaniv2.vercel.app/api/cron/advance',
    headers := jsonb_build_object(
      'Authorization', 'Bearer ' || (select decrypted_secret from vault.decrypted_secrets where name = 'autopilot_cron_secret')
    ),
    timeout_milliseconds := 300000
  ) into req;
  return req;
end; $$;
revoke execute on function public.autopilot_tick() from public, anon, authenticated;

select cron.unschedule('autopilot-advance') where exists (select 1 from cron.job where jobname = 'autopilot-advance');
select cron.schedule('autopilot-advance', '7,22,37,52 * * * *', 'select public.autopilot_tick();');

-- ════════ 0009_render_job_priority.sql ════════
-- Kuyruk önceliği: sesi hazır olan videolar yeni seslendirmelerden önce render edilsin.
-- Önceden yalnızca created_at sırası vardı; eski seslendirme işleri birikince bitmiş
-- seslerin videoları saatlerce bekliyordu.
--   0) ses testi (script_id yok)  1) uzun video  2) shorts  3) senaryo seslendirmesi
create or replace function public.claim_render_job()
returns setof render_jobs
language sql
security definer
set search_path to 'public'
as $$
  update render_jobs set status = 'rendering', attempts = attempts + 1, updated_at = now()
  where id = (
    select id from render_jobs
    where status = 'queued' and attempts < 3
    order by
      case
        when kind = 'voice' and script_id is null then 0
        when kind = 'long' then 1
        when kind = 'short' then 2
        else 3
      end,
      created_at
    for update skip locked
    limit 1
  )
  returning *;
$$;

-- ════════ 0010_worker_pause.sql ════════
-- app_settings.worker_pause = true iken worker yeni iş almaz (süren iş biter).
-- Kod güncellemesinde worker'ı kuyruk bitmeden yeniden başlatmak ya da bakım için kullanılır.
create or replace function public.claim_render_job()
returns setof render_jobs
language sql
security definer
set search_path to 'public'
as $$
  update render_jobs set status = 'rendering', attempts = attempts + 1, updated_at = now()
  where id = (
    select id from render_jobs
    where status = 'queued' and attempts < 3
      and coalesce((select (value)::text = 'true' from app_settings where key = 'worker_pause'), false) = false
    order by
      case
        when kind = 'voice' and script_id is null then 0
        when kind = 'long' then 1
        when kind = 'short' then 2
        else 3
      end,
      created_at
    for update skip locked
    limit 1
  )
  returning *;
$$;

-- ════════ 0011_short_on_screen.sql ════════
-- Short'un ilk saniyelerinde ekranda görünen yazı (seslendirilen ilk cümleden farklı kelimeler)
alter table shorts add column if not exists on_screen_text text;

-- ════════ 0012_pronunciations.sql ════════
-- Seslendirmede yabancı isim / kısaltma okunuşları: {"IMDb": "ay em di bi", ...} (yalnızca TTS'e uygulanır)
alter table scripts add column if not exists pronunciations jsonb;

-- ════════ 0013_publish_flow.sql ════════
-- Yayın akışı: hazır konu "Yüklenecek" (hatırlatma) ya da "Yüklendi" (dosyalar silinir) olarak işaretlenir.
alter table topics add column if not exists ready_at timestamptz;
alter table topics add column if not exists publish_state text check (publish_state in ('planned', 'uploaded'));
alter table topics add column if not exists remind_at timestamptz;
alter table topics add column if not exists reminded_at timestamptz;
alter table topics add column if not exists uploaded_at timestamptz;

-- Hazır olduğu an kaydedilir: 2 günden uzun işaretsiz kalan hazır konu temizlenir
create or replace function public.topics_ready_at() returns trigger language plpgsql set search_path = public as $$
begin
  if new.status = 'ready' and (old.status is distinct from 'ready') then new.ready_at := now(); end if;
  return new;
end $$;
drop trigger if exists trg_topics_ready_at on topics;
create trigger trg_topics_ready_at before update on topics for each row execute function public.topics_ready_at();
-- Mevcut hazır konular tam 2 günlük süreyle başlar (anında silinmesinler)
update topics set ready_at = coalesce(ready_at, now()) where status = 'ready';

-- Tarayıcı bildirim abonelikleri (Web Push). Yalnızca sunucu (service role) erişir.
create table if not exists push_subscriptions (
  endpoint text primary key,
  keys jsonb not null,
  user_agent text,
  created_at timestamptz not null default now()
);
alter table push_subscriptions enable row level security;

-- ════════ 0014_claim_balance.sql ════════
-- İş dağıtımı: seslendirme kuyruğu boşken iki işçi de kurguya gömülmesin.
-- Hiç seslendirme sürmüyorsa sıradaki seslendirme önce alınır (bir işçi sese, diğeri kurguya);
-- bir seslendirme zaten sürüyorsa önce video/short bitirilir.
create or replace function public.claim_render_job()
 returns setof render_jobs
 language sql
 security definer
 set search_path to 'public'
as $function$
  update render_jobs set status = 'rendering', attempts = attempts + 1, updated_at = now()
  where id = (
    select id from render_jobs
    where status = 'queued' and attempts < 3
      and coalesce((select (value)::text = 'true' from app_settings where key = 'worker_pause'), false) = false
    order by
      case
        when kind = 'voice' and script_id is null then 0
        when kind = 'voice' and not exists (
          select 1 from render_jobs r
          where r.kind = 'voice' and r.status = 'rendering' and r.updated_at > now() - interval '4 hours'
        ) then 1
        when kind = 'long' then 2
        when kind = 'short' then 3
        else 4
      end,
      created_at
    for update skip locked
    limit 1
  )
  returning *;
$function$;

-- ════════ 0015_v2_standalone_shorts_trends.sql ════════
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

-- ════════ 0016_v2_seed_channels.sql ════════
-- 0016 (v2): İki başlangıç kanalı. Ad, talimat ve sayılar Ayarlar'dan değiştirilebilir.
insert into channels (slug, name, niche, audience, tone, target_length_min, banned_topics, preferred_sources, settings)
values
(
  'dini', 'Dini Kanal', 'İslami içerik: hadisler, ayetler, dualar, kutsal mekânlar, peygamber ve sahabe kıssaları',
  'Türkiye''deki Müslüman izleyiciler, 18-65 yaş; telefonda kısa ve huzur veren içerik arayanlar',
  'Sakin, saygılı, sıcak. Vaaz vermez, anlatır. Korkutma, abartı ve kesin hüküm yok.',
  10,
  array[
    'mezhep ve tarikat tartışması', 'tekfir', 'siyasi parti ve siyasetçiler', 'diğer dinleri ya da inananları aşağılama',
    'kaynaksız ya da uydurma (mevzu) hadis', 'peygamberlerin ve sahabenin görsel tasviri',
    'kişiye özel helal-haram fetvası', 'kıyamet için tarih vermek', 'mucize şifa / tedavi iddiası'
  ],
  array['kuran.diyanet.gov.tr', 'hadislerleislam.diyanet.gov.tr', 'diyanet.gov.tr', 'islamansiklopedisi.org.tr', 'sunnah.com'],
  jsonb_build_object(
    'autopilot', true,
    'evergreen', true,
    'search_recency', 'any',
    'daily_videos', 1,
    'daily_topics', 4,
    'daily_shorts', 10,
    'long_video', 'manual',
    'shorts_per_video', 1,
    'religious', true,
    'guidance', 'Hedef çok izlenme ve YouTube İş Ortağı Programı. Her hadis ve ayet kaynağıyla (kitap ve numara / sure ve ayet) verilir; zayıf ya da uydurma rivayet kullanılmaz. Ayet meali Diyanet mealine sadık kalır. Peygamberler ve sahabe asla insan figürüyle gösterilmez. Cuma günleri ve kandillerde o güne özel içerik öne alınır.',
    'short_series', jsonb_build_array(
      jsonb_build_object('key', 'hadis', 'label', 'Günün hadisi', 'weight', 3, 'brief', 'Sahih bir hadis, kaynağı (Buhârî/Müslim vb. ve numara) ve iki cümlelik sade açıklaması'),
      jsonb_build_object('key', 'ayet', 'label', 'Ayet ve meali', 'weight', 2, 'brief', 'Bir ayetin Diyanet meali, sure ve ayet numarası, kısa bağlamı'),
      jsonb_build_object('key', 'dua', 'label', 'Kısa dua', 'weight', 2, 'brief', 'Kaynağı belli bir dua (Kur''an ya da sahih hadis), anlamı ve ne zaman okunduğu'),
      jsonb_build_object('key', 'esma', 'label', 'Esmâ-i Hüsnâ', 'weight', 1, 'brief', 'Allah''ın bir ismi, anlamı ve geçtiği ayet'),
      jsonb_build_object('key', 'mekan', 'label', 'Kutsal mekânlar', 'weight', 2, 'brief', 'Kâbe, Mescid-i Nebevî, Mescid-i Aksâ ya da tarihi camiler hakkında az bilinen doğru bir bilgi'),
      jsonb_build_object('key', 'kissa', 'label', 'Kıssadan hisse', 'weight', 2, 'brief', 'Kur''an''daki bir peygamber kıssası ya da sahih kaynaklı sahabe hayatından tek bir an')
    ),
    'trend_queries', jsonb_build_object(
      'long', jsonb_build_array('peygamber kıssaları', 'sahabe hayatı', 'kabir hayatı', 'kıyamet alametleri hadis', 'esmaül hüsna anlamı', 'cennet ehli özellikleri'),
      'short', jsonb_build_array('cuma mesajı', 'hadis-i şerif', 'kabe', 'günün duası', 'ayet meali', 'esmaül hüsna')
    )
  )
),
(
  'tarih', 'Gizemli Tarih', 'Tarihin gizemli olayları, çözülmemiş sırlar, kayıp şehirler ve az bilinen gerçekler',
  'Merak eden genel izleyici, 16-50 yaş',
  'Merak uyandıran, sakin ama gerilimli anlatıcı. Spekülasyonu açıkça spekülasyon diye söyler.',
  10,
  array['komplo teorisini gerçek gibi sunmak', 'güncel siyaset', 'trajedi ve şiddet sömürüsü', 'sahte arkeoloji'],
  array['britannica.com', 'nationalgeographic.com', 'smithsonianmag.com', 'worldhistory.org', 'islamansiklopedisi.org.tr'],
  jsonb_build_object(
    'autopilot', true,
    'evergreen', true,
    'search_recency', 'any',
    'daily_videos', 1,
    'daily_topics', 4,
    'daily_shorts', 10,
    'long_video', 'manual',
    'shorts_per_video', 1,
    'guidance', 'Hedef çok izlenme ve YouTube İş Ortağı Programı. Her bölüm bir merak boşluğuyla biter. Kanıt ile tahmin ayrılır; kanıtı olmayan iddia "bir teoriye göre" diye verilir. Türk ve Osmanlı tarihinden gizemler düzenli yer alır.',
    'short_series', jsonb_build_array(
      jsonb_build_object('key', 'gizem', 'label', 'Çözülmemiş gizem', 'weight', 3, 'brief', 'Hâlâ çözülemeyen tek bir olay: ne oldu, neden açıklanamıyor'),
      jsonb_build_object('key', 'tarihte-bugun', 'label', 'Tarihte bugün', 'weight', 2, 'brief', 'Yayın gününün tarihinde yaşanmış ilginç bir olay (gün ve ay birebir tutmalı)'),
      jsonb_build_object('key', 'bilinmeyen', 'label', 'Az bilinen gerçek', 'weight', 2, 'brief', 'Okulda anlatılmayan, kaynaklı ve şaşırtıcı bir tarih bilgisi'),
      jsonb_build_object('key', 'kayip', 'label', 'Kayıp şehirler ve hazineler', 'weight', 1, 'brief', 'Kaybolmuş bir yer, eser ya da hazine ve bugünkü durumu'),
      jsonb_build_object('key', 'osmanli', 'label', 'Osmanlı''dan', 'weight', 2, 'brief', 'Osmanlı ya da Selçuklu tarihinden kaynaklı, ilginç tek bir anekdot')
    ),
    'trend_queries', jsonb_build_object(
      'long', jsonb_build_array('tarihin çözülemeyen gizemleri', 'kayıp şehir', 'osmanlı sırları', 'antik uygarlık gizemi', 'tarihteki esrarengiz olaylar'),
      'short', jsonb_build_array('tarihte bugün', 'çözülemeyen gizem', 'ilginç tarih bilgileri', 'osmanlı ilginç bilgiler', 'antik mısır gizemi')
    )
  )
)
on conflict (slug) do nothing;

-- ════════ 0017_v2_claim_short_voice.sql ════════
-- 0017 (v2): Bağımsız short seslendirmesi (kind=voice, short_id dolu, script_id boş) ses testiyle karışmasın.
--   0) ses testi  1) senaryo seslendirmesi (hiç ses işi sürmüyorsa)  2) short seslendirmesi (kısa, hızlı biter)
--   3) uzun video  4) short kurgusu  5) diğer seslendirmeler
create or replace function public.claim_render_job()
 returns setof render_jobs
 language sql
 security definer
 set search_path to 'public'
as $function$
  update render_jobs set status = 'rendering', attempts = attempts + 1, updated_at = now()
  where id = (
    select id from render_jobs
    where status = 'queued' and attempts < 3
      and coalesce((select (value)::text = 'true' from app_settings where key = 'worker_pause'), false) = false
    order by
      case
        when kind = 'voice' and script_id is null and short_id is null then 0
        when kind = 'voice' and script_id is not null and not exists (
          select 1 from render_jobs r
          where r.kind = 'voice' and r.script_id is not null and r.status = 'rendering' and r.updated_at > now() - interval '4 hours'
        ) then 1
        when kind = 'voice' and short_id is not null then 2
        when kind = 'long' then 3
        when kind = 'short' then 4
        else 5
      end,
      created_at
    for update skip locked
    limit 1
  )
  returning *;
$function$;
revoke execute on function public.claim_render_job() from public, anon, authenticated;

-- ════════ 0018_service_role_grants.sql ════════
-- 0018 (v2): Yeni Supabase projeleri public tablolara API rollerine otomatik yetki vermiyor.
-- Sunucu yalnızca service_role ile bağlanır; anon/authenticated'a yetki VERİLMEZ (RLS açık, politika yok).
grant usage on schema public to service_role;
grant select, insert, update, delete on all tables in schema public to service_role;
grant usage, select on all sequences in schema public to service_role;
grant execute on all functions in schema public to service_role;
alter default privileges in schema public grant select, insert, update, delete on tables to service_role;
alter default privileges in schema public grant usage, select on sequences to service_role;
alter default privileges in schema public grant execute on functions to service_role;

-- ════════ 0019_v2_manual_long_10_shorts.sql ════════
-- 0019 (v2): Uzun video elle (yalnızca konu adayları gelir, "Video yap" ile hazırlanır), kanal başına günde 10 short.
-- Otomatik pilot 15 dakikada bir (günde 20 short için kapasite).
update channels set settings = settings || '{"long_video": "manual", "daily_shorts": 10, "daily_videos": 1}'::jsonb
where slug in ('dini', 'tarih');
select cron.schedule('autopilot-advance', '7,22,37,52 * * * *', 'select public.autopilot_tick();');

-- ════════ 0020_v2_candidate_check.sql ════════
-- 0020 (v2): Uzun video adayları listeye düşmeden önce doğrulanır. Geçen aday "pending" kalır ve checked_at dolar;
-- geçemeyen doğrudan elenir. "Video yap" denince doğrulanmış aday tekrar doğrulanmadan senaryoya geçer.
alter table topics add column if not exists checked_at timestamptz;
create index if not exists topics_unchecked_idx on topics(channel_id, created_at) where status = 'pending' and checked_at is null;

-- ===== 0021_v3_productions.sql =====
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

-- ===== 0022_blocky_shorts.sql =====
-- 0022: 3B blok animasyon shortları (Blender, işçide çizilir)
alter table productions drop constraint if exists productions_kind_check;
alter table productions add constraint productions_kind_check check (kind in ('ambient', 'ambient_short', 'text_short', 'blocky_short'));

-- Sıra: hızlı yazılı shortlar → blok shortlar → uzun ambiyans
create or replace function public.claim_production() returns setof productions
language sql security definer set search_path = public as $$
  update productions set status = 'rendering', attempts = attempts + 1, updated_at = now()
  where id = (
    select id from productions
    where kind <> 'ambient_short'
      and attempts < 3
      and (status = 'queued' or (status = 'rendering' and updated_at < now() - interval '3 hours'))
      and coalesce((select (value)::text = 'true' from app_settings where key = 'worker_pause'), false) = false
    order by case kind when 'text_short' then 0 when 'blocky_short' then 1 else 2 end, created_at
    for update skip locked
    limit 1
  )
  returning *;
$$;
revoke execute on function public.claim_production() from public, anon, authenticated;
grant execute on function public.claim_production() to service_role;

-- ===== 0024_quran_shorts.sql =====
-- 0023: Kuran shortları (tilavet + Arapça ayet + Diyanet meali)
alter table productions drop constraint if exists productions_kind_check;
alter table productions add constraint productions_kind_check
  check (kind in ('ambient', 'ambient_short', 'text_short', 'blocky_short', 'quran_short'));

create or replace function public.claim_production() returns setof productions
language sql security definer set search_path = public as $$
  update productions set status = 'rendering', attempts = attempts + 1, updated_at = now()
  where id = (
    select id from productions
    where kind <> 'ambient_short'
      and attempts < 3
      and (status = 'queued' or (status = 'rendering' and updated_at < now() - interval '3 hours'))
      and coalesce((select (value)::text = 'true' from app_settings where key = 'worker_pause'), false) = false
    order by case kind when 'text_short' then 0 when 'quran_short' then 0 when 'blocky_short' then 1 else 2 end, created_at
    for update skip locked
    limit 1
  )
  returning *;
$$;
revoke execute on function public.claim_production() from public, anon, authenticated;
grant execute on function public.claim_production() to service_role;
