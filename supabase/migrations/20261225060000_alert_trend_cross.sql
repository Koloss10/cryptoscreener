-- Десятий тип алерту: перетин трендової лінії (trend_cross). Лише розширює перелік дозволених типів, наявні правила не змінює.
alter table public.alert_rules drop constraint alert_rules_type_check;
alter table public.alert_rules add constraint alert_rules_type_check
  check (type in ('price_cross', 'trend_cross', 'price_change', 'volume_spike', 'natr', 'density', 'oi_change', 'corr', 'funding', 'listing'));
