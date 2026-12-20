-- 0020 (v2): Uzun video adayları listeye düşmeden önce doğrulanır. Geçen aday "pending" kalır ve checked_at dolar;
-- geçemeyen doğrudan elenir. "Video yap" denince doğrulanmış aday tekrar doğrulanmadan senaryoya geçer.
alter table topics add column if not exists checked_at timestamptz;
create index if not exists topics_unchecked_idx on topics(channel_id, created_at) where status = 'pending' and checked_at is null;
