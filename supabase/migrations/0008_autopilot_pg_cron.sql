-- 0008: GitHub Actions yerine Supabase pg_cron + pg_net ile otomatik pilotu 30 dk'da bir dürt.
-- CRON_SECRET, Supabase Vault'ta 'autopilot_cron_secret' adıyla saklanır (repoya yazılmaz):
--   select vault.create_secret('<CRON_SECRET>', 'autopilot_cron_secret', 'Vercel /api/cron/advance Bearer token');
create extension if not exists pg_net;
create extension if not exists pg_cron;

create or replace function public.autopilot_tick() returns bigint
language plpgsql security definer set search_path = public, extensions as $$
declare req bigint;
begin
  select net.http_get(
    url := 'https://icerik-ajaniv2.vercel.app/api/cron/advance',
    headers := jsonb_build_object(
      'Authorization', 'Bearer ' || (select decrypted_secret from vault.decrypted_secrets where name = 'autopilot_cron_secret')
    ),
    timeout_milliseconds := 300000
  ) into req;
  return req;
end; $$;
revoke execute on function public.autopilot_tick() from public, anon, authenticated;

select cron.unschedule('autopilot-advance') where exists (select 1 from cron.job where jobname = 'autopilot-advance');
select cron.schedule('autopilot-advance', '7,22,37,52 * * * *', 'select public.autopilot_tick();');
