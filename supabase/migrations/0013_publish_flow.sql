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
