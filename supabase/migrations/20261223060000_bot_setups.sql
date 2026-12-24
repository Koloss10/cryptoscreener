-- «Сторожить / Сетапи / Пропуски» (23.12): сигнали стратегій бота і чим вони закінчились (supabase/functions/bot/watch.mjs).
-- Пише лише сервер (service_role), власник читає свої рядки. Записи старші за 7 днів видаляє сам бот.
-- watch — знімок «чого бот зараз чекає», оновлюється щохвилини; bot_save його не змінює.
create table public.bot_setups (
  id bigint generated always as identity primary key,
  user_id uuid not null references auth.users (id) on delete cascade,
  strategy text not null check (length(strategy) between 1 and 20),
  symbol text not null check (symbol ~ '^[A-Z0-9]{2,20}USDT$'),
  side text check (side in ('long', 'short')),
  sig bigint not null,
  price double precision,
  level double precision,
  outcome text not null check (outcome in ('entered', 'skipped')),
  reason text check (reason is null or length(reason) <= 20),
  note text check (note is null or length(note) <= 200),
  created_at timestamptz not null default now(),
  unique (user_id, strategy, symbol, sig)
);
create index bot_setups_user_time on public.bot_setups (user_id, created_at desc);
alter table public.bot_setups enable row level security;
create policy "own bot setups are readable" on public.bot_setups
  for select to authenticated using (user_id = (select auth.uid()));
revoke all on public.bot_setups from public, anon, authenticated;
grant select on public.bot_setups to authenticated;
grant select, insert, update, delete on public.bot_setups to service_role;

alter table public.bot_settings add column if not exists watch jsonb;
