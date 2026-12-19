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
