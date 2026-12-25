-- «Зупинити й чекати» / «Закрити зараз» (25.12). Власник (вхід + 2FA) зупиняє бота або одну стратегію і, за бажанням,
-- позначає відкриті угоди на закриття; закриває їх бот на сервері найближчим запуском (bos-runner.mjs, runner.mjs).

alter table public.bot_trades add column close_req timestamptz;     -- коли власник попросив закрити угоду

-- p_strategy: null — увесь бот. Повертає, скільки угод тепер чекає на закриття.
-- Рядок налаштувань блокується першим (як і в bot_trade_guard): вхід, що встиг раніше, теж потрапить у закриття.
create function public.bot_stop(p_close boolean, p_strategy text default null)
returns integer language plpgsql volatile security definer set search_path = '' as $$
declare uid uuid := auth.uid(); st jsonb; n integer := 0;
begin
  if uid is null then raise exception 'not authenticated'; end if;
  if not private.mfa_strict() then raise exception 'mfa required'; end if;
  if p_strategy is not null and p_strategy !~ '^[A-Za-z]{2,20}$' then raise exception 'bad strategy'; end if;
  select settings into st from public.bot_settings where user_id = uid for update;
  if not found then return 0; end if;
  if p_strategy is null then
    update public.bot_settings set enabled = false, updated_at = now() where user_id = uid;
  elsif p_strategy = 'bos' then
    if jsonb_typeof(st -> 'bos') = 'object' then
      update public.bot_settings set settings = jsonb_set(st, array['bos', 'live'], 'false'), updated_at = now() where user_id = uid;
    end if;
  elsif jsonb_typeof(st #> array['strat', p_strategy]) = 'object' then
    update public.bot_settings set settings = jsonb_set(st, array['strat', p_strategy, 'live'], 'false'), updated_at = now() where user_id = uid;
  end if;
  if coalesce(p_close, false) then
    update public.bot_trades set close_req = now()
     where user_id = uid and status in ('opening', 'open') and close_req is null and (p_strategy is null or strategy = p_strategy);
    select count(*) into n from public.bot_trades
     where user_id = uid and status in ('opening', 'open') and close_req is not null and (p_strategy is null or strategy = p_strategy);
  end if;
  insert into public.bot_events (user_id, kind, text) values (uid, 'pause',
    case when p_strategy is null then 'Бота зупинено вами' else 'Стратегію зупинено вами' end
    || case when n > 0 then ', угод на закриття: ' || n || '.' else '. Відкриті угоди бот веде далі.' end);
  return n;
end $$;
revoke all on function public.bot_stop(boolean, text) from public, anon;
grant execute on function public.bot_stop(boolean, text) to authenticated;

-- Запуск бота читає налаштування на початку й триває кілька секунд. Якщо за цей час власник усе зупинив, нової угоди не буде:
-- запис угоди робиться ДО ордера, тож відмова тут означає, що ордер не надіслано.
create function private.bot_trade_guard()
returns trigger language plpgsql security definer set search_path = '' as $$
declare on_ boolean; st jsonb;
begin
  select enabled, settings into on_, st from public.bot_settings where user_id = new.user_id for share;
  if not coalesce(on_, false)
     or (new.strategy = 'bos' and (st #>> array['bos', 'live']) is distinct from 'true')
     or (new.strategy is not null and new.strategy <> 'bos' and (st #>> array['strat', new.strategy, 'live']) is distinct from 'true')
  then raise exception 'bot stopped'; end if;
  return new;
end $$;
revoke all on function private.bot_trade_guard() from public, anon, authenticated;
create trigger bot_trade_guard before insert on public.bot_trades for each row execute function private.bot_trade_guard();

-- Кого обробляти: як раніше, плюс 2 години після останньої угоди без результату — щоб дочитати його з біржі й у зупиненого бота
create or replace function public.bot_due_users()
returns table (user_id uuid, settings jsonb)
language sql stable security definer set search_path = '' as $$
  select s.user_id, s.settings || jsonb_build_object('enabled', s.enabled, '_paused', s.paused_at is not null, '_ddFrom', s.dd_from)
  from public.bot_settings s
  where s.enabled or exists (select 1 from public.bot_trades t where t.user_id = s.user_id
    and (t.status in ('opening', 'open')
      or (t.status = 'closed' and t.pnl is null and t.strategy is not null and t.closed_at > now() - interval '2 hours')))
$$;
revoke all on function public.bot_due_users() from public, anon, authenticated;
grant execute on function public.bot_due_users() to service_role;
