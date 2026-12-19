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
