-- 0007: Aynı konu için aynı versiyon iki kez kaydedilemez (Next 14 fetch önbelleği kaynaklı döngüye karşı koruma)
create unique index if not exists scripts_topic_version_uniq on scripts(topic_id, version);
-- Aynı hedef için aynı anda birden fazla bekleyen/çalışan iş olmasın
create unique index if not exists render_jobs_active_uniq
  on render_jobs(kind, coalesce(script_id, '00000000-0000-0000-0000-000000000000'::uuid), coalesce(short_id, '00000000-0000-0000-0000-000000000000'::uuid))
  where status in ('queued','rendering');
