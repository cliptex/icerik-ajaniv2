-- Kuyruk önceliği: sesi hazır olan videolar yeni seslendirmelerden önce render edilsin.
-- Önceden yalnızca created_at sırası vardı; eski seslendirme işleri birikince bitmiş
-- seslerin videoları saatlerce bekliyordu.
--   0) ses testi (script_id yok)  1) uzun video  2) shorts  3) senaryo seslendirmesi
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
