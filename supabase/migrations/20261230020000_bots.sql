-- Кілька ботів на користувача (етап 6, 30.12): до 3 ботів, у кожного свої налаштування, угоди, події й сигнали.
-- Наявний бот стає «Бот 1» з усією історією. Рахунок на біржі один, тому:
--   * одну монету тримає лише один бот (bot_trades_one_coin);
--   * є спільні ліміти на всіх ботів (bot_account): угод одночасно й збиток за добу;
--   * оренда запуску — на користувача, а не на бота (bot_lock_user / bot_unlock_user): боти працюють по черзі.
-- Старі виклики без номера бота діють, доки бот один (на час розгортання); коли їх кілька — помилка 'bot required'.

create table public.bot_account (
  user_id uuid primary key references auth.users (id) on delete cascade,
  max_open integer not null default 3 check (max_open between 1 and 10),
  loss_pct numeric not null default 3 check (loss_pct between 0.5 and 10),
  run_lock_until timestamptz,
  updated_at timestamptz not null default now()
);
alter table public.bot_account enable row level security;
create policy "own bot account is readable" on public.bot_account
  for select to authenticated using (user_id = (select auth.uid()));
revoke all on public.bot_account from public, anon, authenticated;
grant select on public.bot_account to authenticated;
grant select, insert, update, delete on public.bot_account to service_role;
insert into public.bot_account (user_id, run_lock_until) select user_id, run_lock_until from public.bot_settings;

alter table public.bot_settings
  drop constraint bot_settings_pkey,
  add column bot_id bigint generated always as identity primary key,
  add column name text not null default 'Бот 1' check (length(btrim(name)) between 1 and 40),
  add column removed_at timestamptz;          -- прибраний бот: не торгує й не показується, історія лишається
create index bot_settings_user on public.bot_settings (user_id);

alter table public.bot_trades add column bot_id bigint references public.bot_settings (bot_id) on delete cascade;
alter table public.bot_events add column bot_id bigint references public.bot_settings (bot_id) on delete cascade;
alter table public.bot_setups add column bot_id bigint references public.bot_settings (bot_id) on delete cascade;
update public.bot_trades t set bot_id = s.bot_id from public.bot_settings s where s.user_id = t.user_id;
update public.bot_events t set bot_id = s.bot_id from public.bot_settings s where s.user_id = t.user_id;
update public.bot_setups t set bot_id = s.bot_id from public.bot_settings s where s.user_id = t.user_id;
alter table public.bot_trades alter column bot_id set not null;
alter table public.bot_events alter column bot_id set not null;
alter table public.bot_setups alter column bot_id set not null;
create index bot_trades_bot on public.bot_trades (bot_id, id desc);
create index bot_events_bot on public.bot_events (bot_id, created_at desc);
create index bot_setups_bot on public.bot_setups (bot_id, created_at desc);
alter table public.bot_setups add constraint bot_setups_bot_sig unique (bot_id, strategy, symbol, sig);

-- На одному рахунку угоди на одній монеті злились би в одну позицію: монету тримає щонайбільше один бот
create unique index bot_trades_one_coin on public.bot_trades (user_id, exchange, symbol) where status in ('opening', 'open');

-- Рядки без номера бота пише лише попередня версія функції: доки бот один, це він (прибирає міграція *_bots_cleanup.sql)
create function private.bot_fill()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  if new.bot_id is null then
    select min(bot_id) into new.bot_id from public.bot_settings where user_id = new.user_id having count(*) = 1;
  end if;
  return new;
end $$;
revoke all on function private.bot_fill() from public, anon, authenticated;
create trigger bot_fill before insert on public.bot_trades for each row execute function private.bot_fill();
create trigger bot_fill before insert on public.bot_events for each row execute function private.bot_fill();
create trigger bot_fill before insert on public.bot_setups for each row execute function private.bot_fill();

-- Остання межа перед ордером (запис угоди робиться ДО нього): бота чи стратегію зупинено або місця на рахунку немає — ордера не буде.
-- Рядок рахунку блокується першим і тут, і в усіх діях власника, тож зупинка й вхід не розминуться.
create or replace function private.bot_trade_guard()
returns trigger language plpgsql security definer set search_path = '' as $$
declare on_ boolean; st jsonb; room integer; n integer;
begin
  select max_open into room from public.bot_account where user_id = new.user_id for update;
  select enabled, settings into on_, st from public.bot_settings
   where bot_id = new.bot_id and user_id = new.user_id and removed_at is null for share;
  if not coalesce(on_, false)
     or (new.strategy = 'bos' and (st #>> array['bos', 'live']) is distinct from 'true')
     or (new.strategy is not null and new.strategy <> 'bos' and (st #>> array['strat', new.strategy, 'live']) is distinct from 'true')
  then raise exception 'bot stopped'; end if;
  select count(*) into n from public.bot_trades where user_id = new.user_id and status in ('opening', 'open');
  if n >= coalesce(room, 3) then raise exception 'bot account full'; end if;
  return new;
end $$;

-- Бот, з яким працює власник: вхід, 2FA, свій і не прибраний. null — ботів ще немає; без номера — лише коли бот один
create function private.bot_mine(p_bot bigint)
returns bigint language plpgsql volatile security definer set search_path = '' as $$
declare uid uuid := auth.uid(); bid bigint; n integer;
begin
  if uid is null then raise exception 'not authenticated'; end if;
  if not private.mfa_strict() then raise exception 'mfa required'; end if;
  insert into public.bot_account (user_id) values (uid) on conflict (user_id) do nothing;
  perform 1 from public.bot_account where user_id = uid for update;
  if p_bot is null then
    select min(bot_id), count(*) into bid, n from public.bot_settings where user_id = uid and removed_at is null;
    if n > 1 then raise exception 'bot required'; end if;
    return bid;
  end if;
  select bot_id into bid from public.bot_settings where bot_id = p_bot and user_id = uid and removed_at is null for update;
  if not found then raise exception 'bot not found'; end if;
  return bid;
end $$;
revoke all on function private.bot_mine(bigint) from public, anon, authenticated;

drop function public.bot_save(boolean, jsonb);
create function public.bot_save(p_enabled boolean, p_settings jsonb, p_bot bigint default null)
returns void language plpgsql security definer set search_path = '' as $$
declare bid bigint := private.bot_mine(p_bot);
begin
  if p_settings is null or jsonb_typeof(p_settings) <> 'object' or length(p_settings::text) > 8000 then raise exception 'bad settings'; end if;
  if bid is null then
    insert into public.bot_settings (user_id, enabled, settings) values (auth.uid(), coalesce(p_enabled, false), p_settings);
  else
    update public.bot_settings set enabled = coalesce(p_enabled, false), settings = p_settings, updated_at = now() where bot_id = bid;
  end if;
end $$;

drop function public.bot_resume();
create function public.bot_resume(p_bot bigint default null)
returns void language plpgsql volatile security definer set search_path = '' as $$
declare bid bigint := private.bot_mine(p_bot);
begin
  if bid is null then return; end if;
  update public.bot_settings set paused_at = null, pause_note = null, dd_from = now() where bot_id = bid;
  insert into public.bot_events (user_id, bot_id, kind, text) values (auth.uid(), bid, 'resume', 'Паузу знято вручну, просадка рахується заново.');
end $$;

-- «Зупинити й чекати» / «Закрити зараз» — лише для свого бота. p_strategy: null — увесь бот
drop function public.bot_stop(boolean, text);
create function public.bot_stop(p_close boolean, p_strategy text default null, p_bot bigint default null)
returns integer language plpgsql volatile security definer set search_path = '' as $$
declare bid bigint := private.bot_mine(p_bot); st jsonb; n integer := 0;
begin
  if p_strategy is not null and p_strategy !~ '^[A-Za-z]{2,20}$' then raise exception 'bad strategy'; end if;
  if bid is null then return 0; end if;
  select settings into st from public.bot_settings where bot_id = bid for update;
  if p_strategy is null then
    update public.bot_settings set enabled = false, updated_at = now() where bot_id = bid;
  elsif p_strategy = 'bos' then
    if jsonb_typeof(st -> 'bos') = 'object' then
      update public.bot_settings set settings = jsonb_set(st, array['bos', 'live'], 'false'), updated_at = now() where bot_id = bid;
    end if;
  elsif jsonb_typeof(st #> array['strat', p_strategy]) = 'object' then
    update public.bot_settings set settings = jsonb_set(st, array['strat', p_strategy, 'live'], 'false'), updated_at = now() where bot_id = bid;
  end if;
  if coalesce(p_close, false) then
    update public.bot_trades set close_req = now()
     where bot_id = bid and status in ('opening', 'open') and close_req is null and (p_strategy is null or strategy = p_strategy);
    select count(*) into n from public.bot_trades
     where bot_id = bid and status in ('opening', 'open') and close_req is not null and (p_strategy is null or strategy = p_strategy);
  end if;
  insert into public.bot_events (user_id, bot_id, kind, text) values (auth.uid(), bid, 'pause',
    case when p_strategy is null then 'Бота зупинено вами' else 'Стратегію зупинено вами' end
    || case when n > 0 then ', угод на закриття: ' || n || '.' else '. Відкриті угоди бот веде далі.' end);
  return n;
end $$;

-- Копія бота: ті самі налаштування, без угод та історії, завжди вимкнена
create function public.bot_copy(p_bot bigint, p_name text)
returns bigint language plpgsql volatile security definer set search_path = '' as $$
declare bid bigint := private.bot_mine(p_bot); made bigint;
begin
  if bid is null then raise exception 'bot not found'; end if;
  if p_name is null or length(btrim(p_name)) not between 1 and 40 then raise exception 'bad name'; end if;
  if (select count(*) from public.bot_settings where user_id = auth.uid() and removed_at is null) >= 3 then raise exception 'too many bots'; end if;
  insert into public.bot_settings (user_id, enabled, settings, name)
  select user_id, false, settings, btrim(p_name) from public.bot_settings where bot_id = bid returning bot_id into made;
  return made;
end $$;

create function public.bot_rename(p_bot bigint, p_name text)
returns void language plpgsql volatile security definer set search_path = '' as $$
declare bid bigint := private.bot_mine(p_bot);
begin
  if bid is null then raise exception 'bot not found'; end if;
  if p_name is null or length(btrim(p_name)) not between 1 and 40 then raise exception 'bad name'; end if;
  update public.bot_settings set name = btrim(p_name), updated_at = now() where bot_id = bid;
end $$;

-- Прибрати можна лише зупиненого бота без відкритих угод і не останнього; рядки угод лишаються
create function public.bot_remove(p_bot bigint)
returns void language plpgsql volatile security definer set search_path = '' as $$
declare bid bigint := private.bot_mine(p_bot);
begin
  if bid is null then raise exception 'bot not found'; end if;
  if (select enabled from public.bot_settings where bot_id = bid) then raise exception 'bot running'; end if;
  if exists (select 1 from public.bot_trades where bot_id = bid and status in ('opening', 'open')) then raise exception 'bot has trades'; end if;
  if (select count(*) from public.bot_settings where user_id = auth.uid() and removed_at is null) <= 1 then raise exception 'last bot'; end if;
  update public.bot_settings set removed_at = now(), updated_at = now() where bot_id = bid;
end $$;

-- Спільні ліміти на всіх ботів
create function public.bot_limits(p_max_open integer, p_loss_pct numeric)
returns void language plpgsql volatile security definer set search_path = '' as $$
begin
  if auth.uid() is null then raise exception 'not authenticated'; end if;
  if not private.mfa_strict() then raise exception 'mfa required'; end if;
  if p_max_open is null or p_max_open not between 1 and 10 or p_loss_pct is null or p_loss_pct not between 0.5 and 10 then raise exception 'bad limits'; end if;
  insert into public.bot_account (user_id, max_open, loss_pct) values (auth.uid(), p_max_open, p_loss_pct)
  on conflict (user_id) do update set max_open = excluded.max_open, loss_pct = excluded.loss_pct, updated_at = now();
end $$;

revoke all on function public.bot_save(boolean, jsonb, bigint) from public, anon;
revoke all on function public.bot_resume(bigint) from public, anon;
revoke all on function public.bot_stop(boolean, text, bigint) from public, anon;
revoke all on function public.bot_copy(bigint, text) from public, anon;
revoke all on function public.bot_rename(bigint, text) from public, anon;
revoke all on function public.bot_remove(bigint) from public, anon;
revoke all on function public.bot_limits(integer, numeric) from public, anon;
grant execute on function public.bot_save(boolean, jsonb, bigint) to authenticated;
grant execute on function public.bot_resume(bigint) to authenticated;
grant execute on function public.bot_stop(boolean, text, bigint) to authenticated;
grant execute on function public.bot_copy(bigint, text) to authenticated;
grant execute on function public.bot_rename(bigint, text) to authenticated;
grant execute on function public.bot_remove(bigint) to authenticated;
grant execute on function public.bot_limits(integer, numeric) to authenticated;

-- Сервер: пауза на просадці — лише тому боту, у якого вона сталася
drop function public.bot_pause(uuid, text);
create function public.bot_pause(p_uid uuid, p_note text, p_bot bigint default null)
returns void language sql volatile security definer set search_path = '' as $$
  update public.bot_settings set paused_at = now(), pause_note = left(p_note, 300)
   where user_id = p_uid and (p_bot is null or bot_id = p_bot) and removed_at is null and paused_at is null
$$;
revoke all on function public.bot_pause(uuid, text, bigint) from public, anon, authenticated;
grant execute on function public.bot_pause(uuid, text, bigint) to service_role;

-- Оренда запуску — одна на користувача: атомарно, лише вільна або прострочена (як у *_bot_run_lock.sql)
create or replace function public.bot_lock_user(p_uid uuid, p_ms integer)
returns boolean language sql volatile security definer set search_path = '' as $$
  with taken as (
    update public.bot_account a
       set run_lock_until = now() + make_interval(secs => greatest(p_ms, 1000) / 1000.0)
     where a.user_id = p_uid and (a.run_lock_until is null or a.run_lock_until < now())
    returning 1)
  select exists (select 1 from taken)
$$;
create or replace function public.bot_unlock_user(p_uid uuid)
returns void language sql volatile security definer set search_path = '' as $$
  update public.bot_account set run_lock_until = null where user_id = p_uid
$$;
alter table public.bot_settings drop column run_lock_until;

-- Кого обробляти: рядок на бота (умови ті самі, але за угодами цього бота) і спільні ліміти користувача
drop function public.bot_due_users();
create function public.bot_due_users()
returns table (user_id uuid, settings jsonb, bot_id bigint, name text, max_open integer, loss_pct numeric)
language sql stable security definer set search_path = '' as $$
  select s.user_id, s.settings || jsonb_build_object('enabled', s.enabled, '_paused', s.paused_at is not null, '_ddFrom', s.dd_from),
    s.bot_id, s.name, coalesce(a.max_open, 3), coalesce(a.loss_pct, 3)
  from public.bot_settings s left join public.bot_account a on a.user_id = s.user_id
  where s.enabled or exists (select 1 from public.bot_trades t where t.bot_id = s.bot_id
    and (t.status in ('opening', 'open')
      or (t.status = 'closed' and t.pnl is null and t.strategy is not null and t.closed_at > now() - interval '2 hours')))
  order by s.user_id, s.bot_id
$$;
revoke all on function public.bot_due_users() from public, anon, authenticated;
grant execute on function public.bot_due_users() to service_role;
