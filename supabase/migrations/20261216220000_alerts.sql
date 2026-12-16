-- Okavo Scope: алерти на сервері 24/7 і доставка в Telegram.
-- Правила користувач змінює лише через функції нижче (до 30 правил, розмір параметрів обмежений).
-- Перевіряє правила функція alerts раз на хвилину (розклад — окрема міграція *_alerts_schedule.sql, після розгортання функції).
-- Токен Telegram-бота лежить у Vault, браузер його не бачить; зберегти чи видалити токен можна лише з підтвердженим 2FA.

create table public.alert_rules (
  id bigint generated always as identity primary key,
  user_id uuid not null references auth.users (id) on delete cascade,
  name text not null check (char_length(name) between 1 and 60),
  type text not null check (type in ('price_cross', 'price_change', 'volume_spike', 'natr', 'density', 'oi_change', 'corr', 'funding', 'listing')),
  params jsonb not null default '{}' check (jsonb_typeof(params) = 'object' and octet_length(params::text) <= 1000),
  scope jsonb not null default '{}' check (jsonb_typeof(scope) = 'object' and octet_length(scope::text) <= 2000),
  telegram boolean not null default true,
  cooldown_min integer not null default 15 check (cooldown_min between 1 and 1440),
  active boolean not null default true,
  state jsonb not null default '{}',
  last_fired_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index alert_rules_user on public.alert_rules (user_id);
create index alert_rules_active on public.alert_rules (active) where active;
alter table public.alert_rules enable row level security;
create policy "own alert rules are readable" on public.alert_rules
  for select to authenticated using (user_id = (select auth.uid()));
revoke all on public.alert_rules from anon, authenticated;
grant select (id, name, type, params, scope, telegram, cooldown_min, active, last_fired_at, created_at, updated_at)
  on public.alert_rules to authenticated;

create table public.alert_events (
  id bigint generated always as identity primary key,
  user_id uuid not null references auth.users (id) on delete cascade,
  rule_id bigint references public.alert_rules (id) on delete set null,
  rule_name text not null,
  symbol text,
  text text not null,
  telegram_ok boolean,
  created_at timestamptz not null default now()
);
create index alert_events_user_time on public.alert_events (user_id, created_at desc);
alter table public.alert_events enable row level security;
create policy "own alert events are readable" on public.alert_events
  for select to authenticated using (user_id = (select auth.uid()));
revoke all on public.alert_events from anon, authenticated;
grant select on public.alert_events to authenticated;

-- Telegram: токен бота у Vault, чат — тут. test_requested_at: користувач попросив тестове повідомлення (надішле найближчий запуск)
create table public.alert_telegram (
  user_id uuid primary key references auth.users (id) on delete cascade,
  chat_id text not null,
  vault_secret_id uuid not null,
  token_hint text,
  test_requested_at timestamptz,
  last_ok_at timestamptz,
  last_error text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
alter table public.alert_telegram enable row level security;
create policy "own telegram link is readable" on public.alert_telegram
  for select to authenticated using (user_id = (select auth.uid()));
revoke all on public.alert_telegram from anon, authenticated;
grant select (chat_id, token_hint, test_requested_at, last_ok_at, last_error, updated_at) on public.alert_telegram to authenticated;

-- Стан ринку для алертів (список монет біржі для лістингів). Лише сервер.
create table public.alert_market_state (
  key text primary key,
  value jsonb not null,
  updated_at timestamptz not null default now()
);
alter table public.alert_market_state enable row level security;
revoke all on public.alert_market_state from anon, authenticated;

-- Зберегти правило: p_id null — нове. Стан (останні ціни, затримка) скидається при зміні.
create or replace function public.alert_save(p_id bigint, p_name text, p_type text, p_params jsonb, p_scope jsonb, p_telegram boolean, p_cooldown integer)
returns bigint language plpgsql security definer set search_path = '' as $$
declare uid uuid := auth.uid(); rid bigint;
begin
  if uid is null then raise exception 'not authenticated'; end if;
  if p_id is null then
    if (select count(*) from public.alert_rules where user_id = uid) >= 30 then raise exception 'too many alert rules'; end if;
    insert into public.alert_rules (user_id, name, type, params, scope, telegram, cooldown_min)
    values (uid, btrim(p_name), p_type, coalesce(p_params, '{}'), coalesce(p_scope, '{}'), coalesce(p_telegram, true), coalesce(p_cooldown, 15))
    returning id into rid;
  else
    update public.alert_rules set name = btrim(p_name), type = p_type, params = coalesce(p_params, '{}'), scope = coalesce(p_scope, '{}'),
      telegram = coalesce(p_telegram, true), cooldown_min = coalesce(p_cooldown, 15), state = '{}', active = true, updated_at = now()
    where id = p_id and user_id = uid returning id into rid;
    if rid is null then raise exception 'alert rule not found'; end if;
  end if;
  return rid;
end $$;

create or replace function public.alert_toggle(p_id bigint, p_active boolean)
returns void language plpgsql security definer set search_path = '' as $$
begin
  if auth.uid() is null then raise exception 'not authenticated'; end if;
  update public.alert_rules set active = coalesce(p_active, false), state = case when p_active then '{}'::jsonb else state end, updated_at = now()
  where id = p_id and user_id = auth.uid();
end $$;

create or replace function public.alert_delete(p_id bigint)
returns void language plpgsql security definer set search_path = '' as $$
begin
  if auth.uid() is null then raise exception 'not authenticated'; end if;
  delete from public.alert_rules where id = p_id and user_id = auth.uid();
end $$;

-- Підключити Telegram: токен бота від @BotFather і id чату. Лише з 2FA.
create or replace function public.alert_tg_save(p_token text, p_chat text)
returns void language plpgsql security definer set search_path = '' as $$
declare uid uuid := auth.uid(); sid uuid;
begin
  if uid is null then raise exception 'not authenticated'; end if;
  if not private.mfa_strict() then raise exception 'mfa required'; end if;
  p_token := btrim(coalesce(p_token, '')); p_chat := btrim(coalesce(p_chat, ''));
  if p_token !~ '^[0-9]{5,15}:[A-Za-z0-9_-]{30,60}$' then raise exception 'invalid telegram token'; end if;
  if p_chat !~ '^(-?[0-9]{1,20}|@[A-Za-z0-9_]{5,32})$' then raise exception 'invalid telegram chat'; end if;
  select vault_secret_id into sid from public.alert_telegram where user_id = uid;
  if sid is null then
    sid := vault.create_secret(p_token, 'scope_tg_' || uid::text, 'Okavo Scope: токен Telegram-бота для алертів');
    insert into public.alert_telegram (user_id, chat_id, vault_secret_id, token_hint, test_requested_at)
    values (uid, p_chat, sid, right(p_token, 4), now());
  else
    perform vault.update_secret(sid, p_token);
    update public.alert_telegram set chat_id = p_chat, token_hint = right(p_token, 4), test_requested_at = now(),
      last_error = null, updated_at = now() where user_id = uid;
  end if;
end $$;

create or replace function public.alert_tg_delete()
returns void language plpgsql security definer set search_path = '' as $$
declare uid uuid := auth.uid(); sid uuid;
begin
  if uid is null then raise exception 'not authenticated'; end if;
  if not private.mfa_strict() then raise exception 'mfa required'; end if;
  delete from public.alert_telegram where user_id = uid returning vault_secret_id into sid;
  if sid is not null then delete from vault.secrets where id = sid; end if;
end $$;

-- Попросити тестове повідомлення (надсилає найближчий запуск функції alerts)
create or replace function public.alert_tg_test()
returns void language plpgsql security definer set search_path = '' as $$
begin
  if auth.uid() is null then raise exception 'not authenticated'; end if;
  update public.alert_telegram set test_requested_at = now() where user_id = auth.uid();
end $$;

-- Для сервера: активні правила (по 30 на користувача) і Telegram з розшифрованим токеном
create or replace function public.alert_due()
returns setof public.alert_rules language sql stable security definer set search_path = '' as $$
  select r.* from public.alert_rules r
  where r.active and r.id in (select id from public.alert_rules x where x.user_id = r.user_id order by id limit 30)
  order by r.user_id, r.id
$$;

create or replace function public.alert_tg_for(p_uid uuid)
returns table (chat_id text, token text, test_requested_at timestamptz)
language sql stable security definer set search_path = '' as $$
  select t.chat_id, d.decrypted_secret, t.test_requested_at
  from public.alert_telegram t join vault.decrypted_secrets d on d.id = t.vault_secret_id
  where t.user_id = p_uid
$$;

-- Секрет розкладу алертів: функція alerts звіряє заголовок x-alerts-secret
select vault.create_secret(encode(extensions.gen_random_bytes(32), 'hex'), 'scope_alerts_cron', 'Секрет розкладу серверних алертів Scope');

create or replace function public.alert_cron_ok(p_secret text)
returns boolean language sql stable security definer set search_path = '' as $$
  select exists (select 1 from vault.decrypted_secrets where name = 'scope_alerts_cron' and decrypted_secret = p_secret)
$$;

revoke all on function public.alert_save(bigint, text, text, jsonb, jsonb, boolean, integer), public.alert_toggle(bigint, boolean),
  public.alert_delete(bigint), public.alert_tg_save(text, text), public.alert_tg_delete(), public.alert_tg_test(),
  public.alert_due(), public.alert_tg_for(uuid), public.alert_cron_ok(text) from public, anon, authenticated;
grant execute on function public.alert_save(bigint, text, text, jsonb, jsonb, boolean, integer), public.alert_toggle(bigint, boolean),
  public.alert_delete(bigint), public.alert_tg_save(text, text), public.alert_tg_delete(), public.alert_tg_test() to authenticated;
grant execute on function public.alert_due(), public.alert_tg_for(uuid), public.alert_cron_ok(text) to service_role;
