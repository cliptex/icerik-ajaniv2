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
