-- Після розгортання функції bot з номером бота (застосовувати ПІСЛЯ неї): підстановка номера більше не потрібна,
-- а два боти можуть мати той самий сигнал — стара унікальність на користувача заважала б записати другий.
drop trigger bot_fill on public.bot_trades;
drop trigger bot_fill on public.bot_events;
drop trigger bot_fill on public.bot_setups;
drop function private.bot_fill();
alter table public.bot_setups drop constraint bot_setups_user_id_strategy_symbol_sig_key;
