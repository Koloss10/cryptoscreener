-- Історія стакана для перевірки стратегій від плотності й для симулятора: раз на хвилину один рядок на всі монети зі списку
-- (supabase/functions/market/history.mjs). Лише публічні ринкові дані Bybit. Пише сервер, читати можна без входу. Зберігається 30 днів.
create table public.book_history (
  t integer primary key,          -- хвилина Unix
  d jsonb not null                -- { монета: { p, f, w, g, s } }
);
alter table public.book_history enable row level security;
create policy "book history is public" on public.book_history for select to anon, authenticated using (true);
revoke all on public.book_history from public, anon, authenticated;
grant select on public.book_history to anon, authenticated;
grant select, insert, update, delete on public.book_history to service_role;
select cron.schedule('scope-book-history-cleanup', '41 3 * * *', $$ delete from public.book_history where t < extract(epoch from now()) / 60 - 43200 $$);
