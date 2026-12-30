-- Розклад копії угод: раз на хвилину. Застосовувати ПІСЛЯ розгортання функції mirror (verify_jwt = false). Вимкнути: select cron.unschedule('scope-mirror');
select cron.schedule('scope-mirror', '* * * * *', $$
  select net.http_post(
    url := 'https://ozffbhmfyoerdiosbfqq.supabase.co/functions/v1/mirror',
    headers := jsonb_build_object('content-type', 'application/json',
      'x-mirror-secret', (select decrypted_secret from vault.decrypted_secrets where name = 'scope_mirror_cron')),
    body := '{}'::jsonb,
    timeout_milliseconds := 55000)
$$);
