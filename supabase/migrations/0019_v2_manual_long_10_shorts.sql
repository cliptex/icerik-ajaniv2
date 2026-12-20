-- 0019 (v2): Uzun video elle (yalnızca konu adayları gelir, "Video yap" ile hazırlanır), kanal başına günde 10 short.
-- Otomatik pilot 15 dakikada bir (günde 20 short için kapasite).
update channels set settings = settings || '{"long_video": "manual", "daily_shorts": 10, "daily_videos": 1}'::jsonb
where slug in ('dini', 'tarih');
select cron.schedule('autopilot-advance', '7,22,37,52 * * * *', 'select public.autopilot_tick();');
