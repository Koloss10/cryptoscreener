-- Серверний торговий бот Scope: налаштування (вимкнено за замовчуванням), угоди бота, секрет розкладу.
-- Записувати налаштування можна лише через bot_save і лише з підтвердженим 2FA (private.mfa_strict).
-- Розклад запуску — окрема міграція 20261216190100_bot_schedule.sql (застосовувати після розгортання функції bot).

create table public.bot_settings (
  user_id uuid primary key references auth.users (id) on delete cascade,
  enabled boolean not null default false,
  settings jsonb not null default '{}'::jsonb,
  last_run_at timestamptz,
  last_note text,
  updated_at timestamptz not null default now()
);
alter table public.bot_settings enable row level security;
create policy "own bot settings are readable" on public.bot_settings
  for select to authenticated using (user_id = (select auth.uid()));
grant select on public.bot_settings to authenticated;

create table public.bot_trades (
  id bigint generated always as identity primary key,
  user_id uuid not null references auth.users (id) on delete cascade,
  exchange text not null check (exchange in ('bybit', 'binance')),
  symbol text not null check (symbol ~ '^[A-Z0-9]{2,20}USDT$'),
  side text not null check (side in ('long', 'short')),
  status text not null check (status in ('opening', 'open', 'closed', 'failed')),
  notional numeric not null check (notional > 0 and notional <= 5000),
  lev integer not null check (lev between 1 and 10),
  qty numeric, entry numeric, sl numeric, tp numeric, exit numeric, pnl numeric,
  reason text, note text,
  link text not null unique check (link ~ '^cb[0-9a-f]{20}$'),
  created_at timestamptz not null default now(),
  opened_at timestamptz, closed_at timestamptz,
  updated_at timestamptz not null default now()
);
create index bot_trades_user_status on public.bot_trades (user_id, status);
alter table public.bot_trades enable row level security;
create policy "own bot trades are readable" on public.bot_trades
  for select to authenticated using (user_id = (select auth.uid()));
grant select on public.bot_trades to authenticated;

-- Збереження налаштувань із форми «Бот». Перевіряє лише форму й межі; сервер (core.mjs normalizeBot) однаково обрізає все до безпечних меж.
create or replace function public.bot_save(p_enabled boolean, p_settings jsonb)
returns void language plpgsql security definer set search_path = '' as $$
declare uid uuid := auth.uid();
begin
  if uid is null then raise exception 'not authenticated'; end if;
  if not private.mfa_strict() then raise exception 'mfa required'; end if;
  if p_settings is null or jsonb_typeof(p_settings) <> 'object' or length(p_settings::text) > 2000 then raise exception 'bad settings'; end if;
  insert into public.bot_settings (user_id, enabled, settings, updated_at)
  values (uid, coalesce(p_enabled, false), p_settings, now())
  on conflict (user_id) do update set enabled = excluded.enabled, settings = excluded.settings, updated_at = now();
end $$;
revoke all on function public.bot_save(boolean, jsonb) from public, anon;
grant execute on function public.bot_save(boolean, jsonb) to authenticated;

-- Кого обробляти: увімкнені боти і ті, в кого ще є відкриті або незавершені угоди (їх супроводжуємо й після вимкнення)
create or replace function public.bot_due_users()
returns table (user_id uuid, settings jsonb)
language sql stable security definer set search_path = '' as $$
  select s.user_id, s.settings || jsonb_build_object('enabled', s.enabled)
  from public.bot_settings s
  where s.enabled or exists (select 1 from public.bot_trades t where t.user_id = s.user_id and t.status in ('opening', 'open'))
$$;
revoke all on function public.bot_due_users() from public, anon, authenticated;
grant execute on function public.bot_due_users() to service_role;

-- Секрет розкладу: випадкові 32 байти у Vault; функція bot звіряє заголовок x-bot-secret через bot_cron_ok
select vault.create_secret(encode(extensions.gen_random_bytes(32), 'hex'), 'scope_bot_cron', 'Секрет розкладу серверного бота Scope');

create or replace function public.bot_cron_ok(p_secret text)
returns boolean language sql stable security definer set search_path = '' as $$
  select exists (select 1 from vault.decrypted_secrets where name = 'scope_bot_cron' and decrypted_secret = p_secret)
$$;
revoke all on function public.bot_cron_ok(text) from public, anon, authenticated;
grant execute on function public.bot_cron_ok(text) to service_role;
