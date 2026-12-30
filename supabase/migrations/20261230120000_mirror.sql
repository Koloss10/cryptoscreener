-- «Копія угод»: угоди бота повторюються на ДРУГОМУ демо-рахунку Bybit (функція mirror), і ручні угоди демо-рахунку для графіка.
-- За замовчуванням вимкнено. Ключ — у Vault, до браузера не потрапляє; вносить його лише власник через форму (2FA обовʼязкова).
create table public.mirror_accounts (
  user_id uuid primary key references auth.users(id) on delete cascade,
  vault_secret_id uuid not null,
  key_hint text not null,
  status text not null default 'pending' check (status in ('pending', 'ok', 'invalid', 'rejected')),
  enabled boolean not null default false,
  enabled_at timestamptz,
  share numeric not null default 1 check (share >= 0.1 and share <= 3),
  note text,
  last_run_at timestamptz,
  locked_until timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create table public.mirror_trades (
  id bigint generated always as identity primary key,
  user_id uuid not null references auth.users(id) on delete cascade,
  source_id bigint not null,
  symbol text not null,
  side text not null check (side in ('long', 'short')),
  status text not null check (status in ('opening', 'open', 'closed', 'failed', 'skipped')),
  link text not null,
  qty numeric, entry numeric, exit numeric, pnl numeric, fee numeric, note text,
  created_at timestamptz not null default now(),
  opened_at timestamptz,
  closed_at timestamptz,
  unique (user_id, source_id)
);
create index mirror_trades_user on public.mirror_trades (user_id, id desc);
create table public.manual_fills (
  user_id uuid not null references auth.users(id) on delete cascade,
  id text not null,                -- ордер біржі
  symbol text not null,
  side text not null check (side in ('buy', 'sell')),
  qty numeric not null, price numeric not null,
  closing boolean not null,        -- ордер закривав позицію
  t timestamptz not null,
  primary key (user_id, id)
);
create index manual_fills_sym on public.manual_fills (user_id, symbol, t desc);
create table public.manual_fills_state (user_id uuid primary key references auth.users(id) on delete cascade, upto timestamptz not null);

alter table public.mirror_accounts enable row level security;
alter table public.mirror_trades enable row level security;
alter table public.manual_fills enable row level security;
alter table public.manual_fills_state enable row level security;
create policy "own mirror account" on public.mirror_accounts for select to authenticated using (user_id = (select auth.uid()) and private.mfa_strict());
create policy "own mirror trades" on public.mirror_trades for select to authenticated using (user_id = (select auth.uid()) and private.mfa_strict());
create policy "own manual fills" on public.manual_fills for select to authenticated using (user_id = (select auth.uid()) and private.mfa_strict());
revoke all on public.mirror_accounts, public.mirror_trades, public.manual_fills, public.manual_fills_state from public, anon, authenticated;
grant select (user_id, key_hint, status, enabled, share, note, last_run_at) on public.mirror_accounts to authenticated;
grant select on public.mirror_trades, public.manual_fills to authenticated;
grant select, insert, update, delete on public.mirror_accounts, public.mirror_trades, public.manual_fills, public.manual_fills_state to service_role;

-- Секрет зникає разом із рядком, зокрема коли акаунт видаляють каскадом
create trigger mirror_accounts_cleanup before delete on public.mirror_accounts for each row execute function private.exchange_connection_cleanup();

create or replace function public.mirror_save_key(p_key text, p_secret text)
returns void language plpgsql security definer set search_path = '' as $$
declare uid uuid := auth.uid(); sid uuid; payload text;
begin
  if uid is null then raise exception 'not authenticated'; end if;
  if not private.mfa_strict() then raise exception 'mfa required'; end if;
  p_key := btrim(coalesce(p_key, '')); p_secret := btrim(coalesce(p_secret, ''));
  if p_key !~ '^[A-Za-z0-9]{10,128}$' or p_secret !~ '^[A-Za-z0-9]{10,128}$' then raise exception 'invalid key format'; end if;
  perform pg_advisory_xact_lock(hashtext(uid::text || 'mirror'));
  if exists (select 1 from public.mirror_trades where user_id = uid and status in ('opening', 'open')) then raise exception 'mirror has trades'; end if;
  payload := json_build_object('key', p_key, 'secret', p_secret)::text;
  select vault_secret_id into sid from public.mirror_accounts where user_id = uid;
  if sid is null then
    sid := vault.create_secret(payload, 'scope_mirror_' || uid::text, 'Okavo Scope: ключ другого демо-рахунку Bybit');
    insert into public.mirror_accounts (user_id, vault_secret_id, key_hint) values (uid, sid, right(p_key, 4));
  else
    perform vault.update_secret(sid, payload);
    update public.mirror_accounts set key_hint = right(p_key, 4), status = 'pending', enabled = false, enabled_at = null, note = null, updated_at = now() where user_id = uid;
  end if;
end $$;

create or replace function public.mirror_set(p_enabled boolean, p_share numeric)
returns void language plpgsql security definer set search_path = '' as $$
declare uid uuid := auth.uid(); a public.mirror_accounts;
begin
  if uid is null then raise exception 'not authenticated'; end if;
  if not private.mfa_strict() then raise exception 'mfa required'; end if;
  if p_enabled is null or p_share is null or not (p_share >= 0.1 and p_share <= 3) then raise exception 'bad share'; end if;
  select * into a from public.mirror_accounts where user_id = uid for update;
  if not found then raise exception 'mirror not found'; end if;
  if p_enabled and a.status <> 'ok' then raise exception 'mirror not checked'; end if;
  update public.mirror_accounts set enabled = p_enabled, share = round(p_share, 2),
    enabled_at = case when p_enabled and not a.enabled then now() when p_enabled then a.enabled_at end, updated_at = now() where user_id = uid;
end $$;

create or replace function public.mirror_delete()
returns void language plpgsql security definer set search_path = '' as $$
declare uid uuid := auth.uid();
begin
  if uid is null then raise exception 'not authenticated'; end if;
  if not private.mfa_strict() then raise exception 'mfa required'; end if;
  perform pg_advisory_xact_lock(hashtext(uid::text || 'mirror'));
  if exists (select 1 from public.mirror_trades where user_id = uid and status in ('opening', 'open')) then raise exception 'mirror has trades'; end if;
  delete from public.mirror_accounts where user_id = uid;
end $$;

create or replace function public.mirror_secret_for(p_uid uuid)
returns table (api_key text, api_secret text) language sql stable security definer set search_path = '' as $$
  select d.decrypted_secret::json ->> 'key', d.decrypted_secret::json ->> 'secret'
  from public.mirror_accounts a join vault.decrypted_secrets d on d.id = a.vault_secret_id where a.user_id = p_uid
$$;
-- Одночасно одного користувача веде лише один запуск
create or replace function public.mirror_lock(p_uid uuid)
returns boolean language plpgsql security definer set search_path = '' as $$
begin
  update public.mirror_accounts set locked_until = now() + interval '100 seconds' where user_id = p_uid and (locked_until is null or locked_until < now());
  return found;
end $$;

select vault.create_secret(encode(extensions.gen_random_bytes(32), 'hex'), 'scope_mirror_cron', 'Секрет розкладу копії угод Scope');
create or replace function public.mirror_cron_ok(p_secret text)
returns boolean language sql stable security definer set search_path = '' as $$
  select exists (select 1 from vault.decrypted_secrets where name = 'scope_mirror_cron' and decrypted_secret = p_secret)
$$;

revoke all on function public.mirror_save_key(text, text), public.mirror_set(boolean, numeric), public.mirror_delete(),
  public.mirror_secret_for(uuid), public.mirror_lock(uuid), public.mirror_cron_ok(text) from public, anon, authenticated;
grant execute on function public.mirror_save_key(text, text), public.mirror_set(boolean, numeric), public.mirror_delete() to authenticated;
grant execute on function public.mirror_secret_for(uuid), public.mirror_lock(uuid), public.mirror_cron_ok(text) to service_role;
select cron.schedule('scope-manual-fills-cleanup', '47 3 * * *', $$ delete from public.manual_fills where t < now() - interval '90 days' $$);
