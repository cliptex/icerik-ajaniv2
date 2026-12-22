-- 0023: Depo doluluğu (Ayarlar sayfası). storage.objects meta verisindeki boyutları toplar.
-- Panel yalnızca service_role ile bağlanır; storage şeması API'ye açık olmadığından okuma bu fonksiyonla yapılır.
create or replace function public.storage_usage(bucket text default 'media')
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  with o as (
    select split_part(name, '/', 1) as folder,
           coalesce((metadata->>'size')::bigint, 0) as bytes
    from storage.objects
    where bucket_id = bucket
  ), f as (
    select folder, count(*) as files, sum(bytes) as bytes
    from o group by folder
  )
  select jsonb_build_object(
    'total_bytes', coalesce((select sum(bytes) from f), 0),
    'files', coalesce((select sum(files) from f), 0),
    'folders', coalesce((select jsonb_agg(jsonb_build_object('folder', folder, 'files', files, 'bytes', bytes) order by bytes desc) from f), '[]'::jsonb)
  );
$$;

revoke all on function public.storage_usage(text) from public, anon, authenticated;
grant execute on function public.storage_usage(text) to service_role;
