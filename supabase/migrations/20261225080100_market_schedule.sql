-- Розклад збирача ринку: раз на хвилину pg_cron через pg_net викликає функцію market із секретом із Vault.
-- Застосовувати ПІСЛЯ розгортання функції market (verify_jwt = false). Вимкнути: select cron.unschedule('scope-market');
select cron.schedule('scope-market', '* * * * *', $$
  select net.http_post(
    url := 'https://ozffbhmfyoerdiosbfqq.supabase.co/functions/v1/market',
    headers := jsonb_build_object('content-type', 'application/json',
      'x-market-secret', (select decrypted_secret from vault.decrypted_secrets where name = 'scope_market_cron')),
    body := '{}'::jsonb,
    timeout_milliseconds := 55000)
$$);
-- Журнал запусків pg_cron сам не чиститься і росте щохвилини: лишаємо 7 днів
select cron.schedule('scope-cron-log-cleanup', '17 3 * * *', $$ delete from cron.job_run_details where end_time < now() - interval '7 days' $$);
