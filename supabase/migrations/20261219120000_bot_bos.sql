-- Стратегія «Злам структури» на серверному боті (етап 1, 19.12): угода знає свою стратегію й план моделі
-- (рівні, стоп, тейки, стан ведення по свічках). Старі угоди — strategy null (сигнал помічника), поведінка без змін.
alter table public.bot_trades
  add column strategy text check (strategy is null or strategy = 'bos'),
  add column plan jsonb check (plan is null or (jsonb_typeof(plan) = 'object' and length(plan::text) <= 16000));
create index bot_trades_user_strategy on public.bot_trades (user_id, strategy, created_at) where strategy is not null;
