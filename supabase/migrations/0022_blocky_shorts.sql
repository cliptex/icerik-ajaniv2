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
