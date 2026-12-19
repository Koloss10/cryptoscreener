-- Конструктор «Злам структури» (етап 2, 19.12): збережена стратегія з усіма полями (чорний список 30 монет, 4 фільтри,
-- розклад, свої частки) займає до ~2,4 тис. символів, а разом з основними налаштуваннями бота більше за стару межу 2000.
-- Межу піднято до 8000; решта перевірок (вхід, 2FA, тип) — без змін.
create or replace function public.bot_save(p_enabled boolean, p_settings jsonb)
returns void language plpgsql security definer set search_path = '' as $$
declare uid uuid := auth.uid();
begin
  if uid is null then raise exception 'not authenticated'; end if;
  if not private.mfa_strict() then raise exception 'mfa required'; end if;
  if p_settings is null or jsonb_typeof(p_settings) <> 'object' or length(p_settings::text) > 8000 then raise exception 'bad settings'; end if;
  insert into public.bot_settings (user_id, enabled, settings, updated_at)
  values (uid, coalesce(p_enabled, false), p_settings, now())
  on conflict (user_id) do update set enabled = excluded.enabled, settings = excluded.settings, updated_at = now();
end $$;
revoke all on function public.bot_save(boolean, jsonb) from public, anon;
grant execute on function public.bot_save(boolean, jsonb) to authenticated;
