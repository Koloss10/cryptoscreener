-- Збирач ринку 24/7 (функція market): плотності й формації 40 монет Bybit. Дані однакові для всіх, без жодної інформації про користувачів,
-- тому їх видно й без входу. Пише лише сервер (службовий ключ).

-- Готові знімки: 'dens' — плотності, 'fstats' — статистика формацій, 'fslots' — службовий стан
create table public.market_public (
  key text primary key check (length(key) between 1 and 20),
  data jsonb not null,
  updated_at timestamptz not null default now()
);
alter table public.market_public enable row level security;
create policy "market snapshots are public" on public.market_public for select to anon, authenticated using (true);
revoke all on public.market_public from public, anon, authenticated;
grant select on public.market_public to anon, authenticated;
grant select, insert, update, delete on public.market_public to service_role;

-- Сигнали формацій і їхній результат; t — час свічки сигналу, мс. Зберігаються 31 день.
create table public.formation_signals (
  id text primary key check (length(id) <= 80),
  symbol text not null,
  type text not null,
  side text not null check (side in ('long', 'short')),
  style text not null check (style in ('scalp', 'mid', 'long')),
  t bigint not null,
  entry double precision not null,
  stop double precision not null,
  take double precision not null,
  status text not null check (status in ('open', 'win', 'loss', 'expired', 'unknown')),
  r real,
  closed_t bigint
);
create index formation_signals_time on public.formation_signals (t desc);
create index formation_signals_open on public.formation_signals (style) where status = 'open';
alter table public.formation_signals enable row level security;
create policy "formation signals are public" on public.formation_signals for select to anon, authenticated using (true);
revoke all on public.formation_signals from public, anon, authenticated;
grant select on public.formation_signals to anon, authenticated;
grant select, insert, update, delete on public.formation_signals to service_role;

-- Статистика за 1, 7 і 30 днів по стилях → market_public 'fstats'; заодно прибирає сигнали, старші за 31 день.
-- Формули ті самі, що у Formations.stats: комісія 0,1 % позиції, winrate без угод, закритих за часом.
create or replace function public.market_form_stats_refresh()
returns void language plpgsql security definer set search_path = '' as $$
declare now_ms bigint := (extract(epoch from now()) * 1000)::bigint; body jsonb;
begin
  delete from public.formation_signals where t < now_ms - 31 * 86400000::bigint;
  select coalesce(jsonb_agg(to_jsonb(x)), '[]') into body from (
    select coalesce(s.style, 'all') as style, s.type, w.days, count(*) as n,
      count(*) filter (where s.status = 'open') as open,
      count(*) filter (where s.status = 'unknown') as unknown,
      count(*) filter (where s.status = 'win') as wins,
      count(*) filter (where s.status = 'loss') as losses,
      count(*) filter (where s.status = 'expired') as expired,
      round(avg(s.r)::numeric, 3) as avg_r,
      round(avg(s.r - 0.1 / nullif(abs(s.entry - s.stop) / s.entry * 100, 0))::numeric, 3) as avg_net_r
    from public.formation_signals s join (values (1), (7), (30)) as w(days) on s.t >= now_ms - w.days * 86400000::bigint
    group by grouping sets ((s.style, s.type, w.days), (s.type, w.days))
  ) x;
  insert into public.market_public (key, data, updated_at)
  values ('fstats', jsonb_build_object('at', now_ms, 'since', (select min(t) from public.formation_signals), 'rows', body), now())
  on conflict (key) do update set data = excluded.data, updated_at = excluded.updated_at;
end $$;

-- Секрет розкладу: функція market звіряє заголовок x-market-secret
select vault.create_secret(encode(extensions.gen_random_bytes(32), 'hex'), 'scope_market_cron', 'Секрет розкладу збирача ринку Scope');
create or replace function public.market_cron_ok(p_secret text)
returns boolean language sql stable security definer set search_path = '' as $$
  select exists (select 1 from vault.decrypted_secrets where name = 'scope_market_cron' and decrypted_secret = p_secret)
$$;

revoke all on function public.market_form_stats_refresh(), public.market_cron_ok(text) from public, anon, authenticated;
grant execute on function public.market_form_stats_refresh(), public.market_cron_ok(text) to service_role;
