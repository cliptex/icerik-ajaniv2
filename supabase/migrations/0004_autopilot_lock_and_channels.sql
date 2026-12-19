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
