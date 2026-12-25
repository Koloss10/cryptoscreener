-- «Натовп і великі» (25.12): де були натовп (Bybit) і топ-трейдери (Binance) у мить сигналу — % у Long і зміна за 4 год, п. п.
alter table public.bot_setups
  add column if not exists crowd real,
  add column if not exists crowd4 real,
  add column if not exists top real,
  add column if not exists top4 real;

-- Спільні ринкові дані, однакові для всіх (зараз лише звіт CFTC, ключ 'cot'): пише сервер бота, читають користувачі після входу.
create table public.market_facts (
  key text primary key check (length(key) between 1 and 20),
  data jsonb not null,
  updated_at timestamptz not null default now()
);
alter table public.market_facts enable row level security;
create policy "market facts are readable" on public.market_facts for select to authenticated using (true);
revoke all on public.market_facts from public, anon, authenticated;
grant select on public.market_facts to authenticated;
grant select, insert, update, delete on public.market_facts to service_role;
