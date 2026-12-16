-- Розклад серверного бота Scope: раз на хвилину pg_cron через pg_net викликає функцію bot із секретом із Vault.
-- Застосовувати ПІСЛЯ розгортання функції bot (verify_jwt = false). Вимкнути розклад: select cron.unschedule('scope-bot');
-- Сам розклад нічого не торгує: бот кожного користувача вимкнений, доки той не ввімкне його у вкладці «Бот» (з 2FA).
create extension if not exists pg_cron;
create extension if not exists pg_net;

select cron.schedule('scope-bot', '* * * * *', $$
  select net.http_post(
    url := 'https://ozffbhmfyoerdiosbfqq.supabase.co/functions/v1/bot',
    headers := jsonb_build_object('content-type', 'application/json',
      'x-bot-secret', (select decrypted_secret from vault.decrypted_secrets where name = 'scope_bot_cron')),
    body := '{}'::jsonb,
    timeout_milliseconds := 55000)
$$);
