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
