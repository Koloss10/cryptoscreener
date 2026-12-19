-- Стратегії каталогу на серверному боті (19.12): угода може належати «Зламу структури» ('bos') або стратегії каталогу
-- (js/trade/strat-core.js, LIVE_IDS). Налаштування — у bot_settings.settings.strat (bot_save, 2FA), окремих колонок не треба.
alter table public.bot_trades drop constraint if exists bot_trades_strategy_check;
alter table public.bot_trades add constraint bot_trades_strategy_check check (strategy is null or strategy in
  ('bos', 'lvlBounce', 'lvlBreak', 'trBounce', 'trBreak', 'impFade', 'impCont'));
