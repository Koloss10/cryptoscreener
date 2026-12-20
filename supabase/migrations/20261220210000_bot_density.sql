-- Стратегії від плотностей на серверному боті (20.12): угоди зі strategy = 'denBounce' / 'denBreak' (supabase/functions/bot/den-live.mjs).
-- walls — пам'ять великих заявок для «Пробою плотності» між запусками; пише лише сервер (службовий ключ), bot_save її не змінює.
alter table public.bot_trades drop constraint if exists bot_trades_strategy_check;
alter table public.bot_trades add constraint bot_trades_strategy_check check (strategy is null or strategy in
  ('bos', 'lvlBounce', 'lvlBreak', 'trBounce', 'trBreak', 'impFade', 'impCont', 'dca', 'denBounce', 'denBreak'));
alter table public.bot_settings add column if not exists walls jsonb not null default '{}'::jsonb;
