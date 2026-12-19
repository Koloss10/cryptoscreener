-- Журнал подій серверного бота і пауза на просадці (19.12).
-- Пауза: сервер (функція bot) ставить її сам, коли закриті угоди від dd_from просіли від піку на ddPausePct % депозиту
-- (bot_pause, лише service_role). Зняти паузу може лише власник з підтвердженою 2FA (bot_resume); відлік просадки
-- тоді починається заново (dd_from = now()), інакше бот одразу знову став би на паузу через ті самі угоди.

alter table public.bot_settings
  add column paused_at timestamptz,
  add column pause_note text check (pause_note is null or length(pause_note) <= 300),
  add column dd_from timestamptz not null default now();

create table public.bot_events (
  id bigint generated always as identity primary key,
  user_id uuid not null references auth.users (id) on delete cascade,
  kind text not null check (kind in ('trade', 'pause', 'resume', 'error')),
  symbol text check (symbol is null or symbol ~ '^[A-Z0-9]{2,20}USDT$'),
  text text not null check (length(text) between 1 and 500),
  created_at timestamptz not null default now()
);
create index bot_events_user_time on public.bot_events (user_id, created_at desc);
alter table public.bot_events enable row level security;
create policy "own bot events are readable" on public.bot_events
  for select to authenticated using (user_id = (select auth.uid()));
grant select on public.bot_events to authenticated;

-- Кого обробляти: як раніше, плюс стан паузи й початок відліку просадки (службові ключі з «_», форма їх не пише)
create or replace function public.bot_due_users()
returns table (user_id uuid, settings jsonb)
language sql stable security definer set search_path = '' as $$
  select s.user_id, s.settings || jsonb_build_object('enabled', s.enabled, '_paused', s.paused_at is not null, '_ddFrom', s.dd_from)
  from public.bot_settings s
  where s.enabled or exists (select 1 from public.bot_trades t where t.user_id = s.user_id and t.status in ('opening', 'open'))
$$;
revoke all on function public.bot_due_users() from public, anon, authenticated;
grant execute on function public.bot_due_users() to service_role;

-- Сервер: поставити паузу (лише якщо її ще немає) і записати подію
create or replace function public.bot_pause(p_uid uuid, p_note text)
returns void language plpgsql volatile security definer set search_path = '' as $$
begin
  update public.bot_settings set paused_at = now(), pause_note = left(p_note, 300)
   where user_id = p_uid and paused_at is null;
end $$;
revoke all on function public.bot_pause(uuid, text) from public, anon, authenticated;
grant execute on function public.bot_pause(uuid, text) to service_role;

-- Власник: зняти паузу (2FA), відлік просадки — з цього моменту
create or replace function public.bot_resume()
returns void language plpgsql volatile security definer set search_path = '' as $$
declare uid uuid := auth.uid();
begin
  if uid is null then raise exception 'not authenticated'; end if;
  if not private.mfa_strict() then raise exception 'mfa required'; end if;
  update public.bot_settings set paused_at = null, pause_note = null, dd_from = now() where user_id = uid;
  insert into public.bot_events (user_id, kind, text) values (uid, 'resume', 'Паузу знято вручну, просадка рахується заново.');
end $$;
revoke all on function public.bot_resume() from public, anon;
grant execute on function public.bot_resume() to authenticated;
