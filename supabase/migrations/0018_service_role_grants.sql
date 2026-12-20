-- 0018 (v2): Yeni Supabase projeleri public tablolara API rollerine otomatik yetki vermiyor.
-- Sunucu yalnızca service_role ile bağlanır; anon/authenticated'a yetki VERİLMEZ (RLS açık, politika yok).
grant usage on schema public to service_role;
grant select, insert, update, delete on all tables in schema public to service_role;
grant usage, select on all sequences in schema public to service_role;
grant execute on all functions in schema public to service_role;
alter default privileges in schema public grant select, insert, update, delete on tables to service_role;
alter default privileges in schema public grant usage, select on sequences to service_role;
alter default privileges in schema public grant execute on functions to service_role;
