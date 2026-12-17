-- Оренда запуску бота на користувача: якщо запуск розкладу затягнеться понад хвилину, наступний не обробляє того самого
-- користувача паралельно (інакше обидва могли б відкрити вхід). Взяти оренду можна, лише коли вона вільна або прострочена;
-- UPDATE з умовою атомарний (рядок блокується), тож з двох одночасних запусків оренду отримає лише один.
-- Прострочена оренда (функцію перервали, не відпустивши) звільняється сама через p_ms мілісекунд.

alter table public.bot_settings add column if not exists run_lock_until timestamptz;

create or replace function public.bot_lock_user(p_uid uuid, p_ms integer)
returns boolean language sql volatile security definer set search_path = '' as $$
  with taken as (
    update public.bot_settings s
       set run_lock_until = now() + make_interval(secs => greatest(p_ms, 1000) / 1000.0)
     where s.user_id = p_uid and (s.run_lock_until is null or s.run_lock_until < now())
    returning 1)
  select exists (select 1 from taken)
$$;
revoke all on function public.bot_lock_user(uuid, integer) from public, anon, authenticated;
grant execute on function public.bot_lock_user(uuid, integer) to service_role;

create or replace function public.bot_unlock_user(p_uid uuid)
returns void language sql volatile security definer set search_path = '' as $$
  update public.bot_settings set run_lock_until = null where user_id = p_uid
$$;
revoke all on function public.bot_unlock_user(uuid) from public, anon, authenticated;
grant execute on function public.bot_unlock_user(uuid) to service_role;
