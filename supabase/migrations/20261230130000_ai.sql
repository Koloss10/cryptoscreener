-- Розбір графіка ШІ (функція ai): безкоштовний ключ Gemini власника у Vault, ліміт запитів на добу. Ключ до браузера не потрапляє.
create table public.ai_keys (
  user_id uuid primary key references auth.users(id) on delete cascade,
  vault_secret_id uuid not null,
  key_hint text not null,
  updated_at timestamptz not null default now()
);
create table public.ai_usage (
  user_id uuid primary key references auth.users(id) on delete cascade,
  day date not null, n integer not null, last_at timestamptz not null
);
alter table public.ai_keys enable row level security;
alter table public.ai_usage enable row level security;
create policy "own ai key" on public.ai_keys for select to authenticated using (user_id = (select auth.uid()) and private.mfa_strict());
revoke all on public.ai_keys, public.ai_usage from public, anon, authenticated;
grant select (user_id, key_hint) on public.ai_keys to authenticated;
grant select, insert, update, delete on public.ai_keys, public.ai_usage to service_role;
create trigger ai_keys_cleanup before delete on public.ai_keys for each row execute function private.exchange_connection_cleanup();

create or replace function public.ai_key_save(p_key text)
returns void language plpgsql security definer set search_path = '' as $$
declare uid uuid := auth.uid(); sid uuid;
begin
  if uid is null then raise exception 'not authenticated'; end if;
  if not private.mfa_strict() then raise exception 'mfa required'; end if;
  p_key := btrim(coalesce(p_key, ''));
  if p_key !~ '^[A-Za-z0-9_.-]{20,200}$' then raise exception 'invalid key format'; end if;
  perform pg_advisory_xact_lock(hashtext(uid::text || 'ai'));
  select vault_secret_id into sid from public.ai_keys where user_id = uid;
  if sid is null then
    sid := vault.create_secret(p_key, 'scope_ai_' || uid::text, 'Okavo Scope: ключ Gemini');
    insert into public.ai_keys (user_id, vault_secret_id, key_hint) values (uid, sid, right(p_key, 4));
  else
    perform vault.update_secret(sid, p_key);
    update public.ai_keys set key_hint = right(p_key, 4), updated_at = now() where user_id = uid;
  end if;
end $$;
create or replace function public.ai_key_delete()
returns void language plpgsql security definer set search_path = '' as $$
begin
  if auth.uid() is null then raise exception 'not authenticated'; end if;
  if not private.mfa_strict() then raise exception 'mfa required'; end if;
  delete from public.ai_keys where user_id = auth.uid();
end $$;
create or replace function public.ai_secret_for(p_uid uuid)
returns text language sql stable security definer set search_path = '' as $$
  select d.decrypted_secret from public.ai_keys a join vault.decrypted_secrets d on d.id = a.vault_secret_id where a.user_id = p_uid
$$;
-- Дозвіл на один запит: 'ok', 'fast' (частіше ніж раз на 5 с) або 'day' (добовий ліміт)
create or replace function public.ai_claim(p_uid uuid, p_day_max integer)
returns text language plpgsql security definer set search_path = '' as $$
declare u public.ai_usage; today date := (now() at time zone 'utc')::date;
begin
  insert into public.ai_usage (user_id, day, n, last_at) values (p_uid, today, 0, 'epoch') on conflict (user_id) do nothing;
  select * into u from public.ai_usage where user_id = p_uid for update;
  if u.last_at > now() - interval '5 seconds' then return 'fast'; end if;
  if u.day = today and u.n >= p_day_max then return 'day'; end if;
  update public.ai_usage set day = today, n = case when u.day = today then u.n + 1 else 1 end, last_at = now() where user_id = p_uid;
  return 'ok';
end $$;
revoke all on function public.ai_key_save(text), public.ai_key_delete(), public.ai_secret_for(uuid), public.ai_claim(uuid, integer) from public, anon, authenticated;
grant execute on function public.ai_key_save(text), public.ai_key_delete() to authenticated;
grant execute on function public.ai_secret_for(uuid), public.ai_claim(uuid, integer) to service_role;
