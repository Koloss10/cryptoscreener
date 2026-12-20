-- Усереднення (DCA) на серверному боті (20.12): угода зі strategy = 'dca' (supabase/functions/bot/dca-live.mjs).
-- Налаштування — bot_settings.settings.strat.dca = { p, live } (bot_save, 2FA).
alter table public.bot_trades drop constraint if exists bot_trades_strategy_check;
alter table public.bot_trades add constraint bot_trades_strategy_check check (strategy is null or strategy in
  ('bos', 'lvlBounce', 'lvlBreak', 'trBounce', 'trBreak', 'impFade', 'impCont', 'dca'));
