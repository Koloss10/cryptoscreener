-- Розклад серверних алертів Scope: раз на хвилину pg_cron через pg_net викликає функцію alerts із секретом із Vault.
-- Застосовувати ПІСЛЯ розгортання функції alerts (verify_jwt = false). Вимкнути: select cron.unschedule('scope-alerts');
create extension if not exists pg_cron;
create extension if not exists pg_net;

select cron.schedule('scope-alerts', '* * * * *', $$
  select net.http_post(
    url := 'https://ozffbhmfyoerdiosbfqq.supabase.co/functions/v1/alerts',
    headers := jsonb_build_object('content-type', 'application/json',
      'x-alerts-secret', (select decrypted_secret from vault.decrypted_secrets where name = 'scope_alerts_cron')),
    body := '{}'::jsonb,
    timeout_milliseconds := 55000)
$$);
