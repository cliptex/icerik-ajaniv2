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
