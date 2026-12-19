-- 0006: Ses profili deneme işi: script_id/short_id olmadan 'voice' işine izin ver
alter table render_jobs drop constraint if exists render_jobs_check;
alter table render_jobs add constraint render_jobs_target_check
  check (kind = 'voice' or script_id is not null or short_id is not null);
