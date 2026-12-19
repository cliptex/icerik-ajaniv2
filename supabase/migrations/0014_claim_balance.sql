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
