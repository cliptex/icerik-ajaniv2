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
