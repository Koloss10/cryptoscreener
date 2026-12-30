-- Етап 7 (30.12): комісії угод і автопауза збиткової стратегії.
-- fee — комісії входу й виходу з біржі (Bybit closed-pnl: openFee + closeFee), USDT; null — біржа не віддала або угода старіша.
-- strat_pause — { стратегія: { at, note } — на паузі, { from } — відновлено: рахуються лише угоди, закриті після from }.
--   Ставить сервер (bot_strat_pause, лише service_role), знімає лише власник із 2FA (bot_strat_resume).
alter table public.bot_trades add column fee numeric;
alter table public.bot_settings add column strat_pause jsonb not null default '{}'::jsonb check (jsonb_typeof(strat_pause) = 'object');

create function public.bot_strat_pause(p_uid uuid, p_bot bigint, p_strategy text, p_note text)
returns void language plpgsql volatile security definer set search_path = '' as $$
begin
  if p_strategy is null or p_strategy !~ '^[A-Za-z]{2,20}$' then raise exception 'bad strategy'; end if;
  update public.bot_settings
     set strat_pause = strat_pause || jsonb_build_object(p_strategy, jsonb_build_object('at', now(), 'note', left(p_note, 300)))
   where bot_id = p_bot and user_id = p_uid and removed_at is null;
end $$;
revoke all on function public.bot_strat_pause(uuid, bigint, text, text) from public, anon, authenticated;
grant execute on function public.bot_strat_pause(uuid, bigint, text, text) to service_role;

create function public.bot_strat_resume(p_strategy text, p_bot bigint default null)
returns void language plpgsql volatile security definer set search_path = '' as $$
declare bid bigint := private.bot_mine(p_bot);
begin
  if p_strategy is null or p_strategy !~ '^[A-Za-z]{2,20}$' then raise exception 'bad strategy'; end if;
  if bid is null then return; end if;
  update public.bot_settings set strat_pause = strat_pause || jsonb_build_object(p_strategy, jsonb_build_object('from', now()))
   where bot_id = bid and strat_pause #>> array[p_strategy, 'at'] is not null;
  if not found then return; end if;
  insert into public.bot_events (user_id, bot_id, kind, text)
  values (auth.uid(), bid, 'resume', 'Стратегію відновлено вручну, її збитки рахуються заново.');
end $$;
revoke all on function public.bot_strat_resume(text, bigint) from public, anon;
grant execute on function public.bot_strat_resume(text, bigint) to authenticated;

-- Останні угоди однієї стратегії бота з відомим результатом
create index bot_trades_strat_closed on public.bot_trades (bot_id, strategy, closed_at desc) where status = 'closed';

-- Кого обробляти: як раніше (*_bots.sql), плюс паузи стратегій (_stratPause)
create or replace function public.bot_due_users()
returns table (user_id uuid, settings jsonb, bot_id bigint, name text, max_open integer, loss_pct numeric)
language sql stable security definer set search_path = '' as $$
  select s.user_id, s.settings || jsonb_build_object('enabled', s.enabled, '_paused', s.paused_at is not null, '_ddFrom', s.dd_from, '_stratPause', s.strat_pause),
    s.bot_id, s.name, coalesce(a.max_open, 3), coalesce(a.loss_pct, 3)
  from public.bot_settings s left join public.bot_account a on a.user_id = s.user_id
  where s.enabled or exists (select 1 from public.bot_trades t where t.bot_id = s.bot_id
    and (t.status in ('opening', 'open')
      or (t.status = 'closed' and t.pnl is null and t.strategy is not null and t.closed_at > now() - interval '2 hours')))
  order by s.user_id, s.bot_id
$$;
