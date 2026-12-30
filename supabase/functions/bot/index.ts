// Okavo Scope: серверний торговий бот (лише Bybit Demo і Binance Futures Testnet — адреси зашиті в exchanges.ts).
// Викликається розкладом pg_cron раз на хвилину (міграція *_bot_schedule.sql) із секретом у заголовку x-bot-secret;
// секрет лежить у Vault і перевіряється RPC bot_cron_ok. verify_jwt = false (розклад не має JWT користувача).
// Уся логіка — у runner.mjs / core.mjs / market.mjs (тестуються без Deno); тут лише зʼєднання.
// Розгортати ВСІ файли теки разом (23): index.ts, runner.mjs, account.mjs (кілька ботів, спільні ліміти), core.mjs, guards.mjs (запобіжники), market.mjs, exchanges.ts, sign.js, assist-core.js, metrics.js,
// bos-runner.mjs, bos-live.mjs, dca-live.mjs (усереднення), den-live.mjs (плотності), settle.mjs (результати з біржі), watch.mjs (що сторожить, сигнали й пропуски), crowd.mjs (натовп і великі, звіт CFTC), bos-core.js, bos-config.js (стратегія «Злам структури»),
// crowd-core.js (копія з js/trade/), scan-core.js («Де шукати»: фільтри, ринок, розклад), strat-core.js (каталог стратегій; копії з js/trade/, strat-core.js імпортується після bos-core.js), density.js (копія з js/density/).
import { createClient } from "npm:@supabase/supabase-js@2.45.4";
import { binance, bybit, BYBIT, closePosition, marketNotional } from "./exchanges.ts";
import { runAll } from "./runner.mjs";
import { closedRange } from "./settle.mjs";
import { refreshFunds } from "./crowd.mjs";
import "./assist-core.js";
import "./metrics.js";
import "./bos-core.js";
import "./bos-config.js";
import "./crowd-core.js";
import "./scan-core.js";
import "./strat-core.js";
import "./density.js";

const A = (globalThis as any).AssistCore;
const Metrics = (globalThis as any).Metrics;
const B = (globalThis as any).BosCore;
const BC = (globalThis as any).BosConfig;
const SC = (globalThis as any).StratCore;
const D = (globalThis as any).Density;
const X = (globalThis as any).ScanCore;
const C = (globalThis as any).CrowdCore;
const noSession = { persistSession: false, autoRefreshToken: false };
const env = (name: string): string => { const v = Deno.env.get(name); if (!v) throw new Error(`missing env ${name}`); return v; };
const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
const must = <T>(r: { data: T; error: { message: string } | null }): T => { if (r.error) throw new Error(r.error.message); return r.data; };

Deno.serve(async (req: Request) => {
  if (req.method !== "POST") return json(405, { error: "method not allowed" });
  const secret = req.headers.get("x-bot-secret") ?? "";
  if (!/^[0-9a-f]{64}$/.test(secret)) return json(401, { error: "unauthorized" });
  const db = createClient(env("SUPABASE_URL"), env("SUPABASE_SERVICE_ROLE_KEY"), { auth: noSession });
  if ((await db.rpc("bot_cron_ok", { p_secret: secret })).data !== true) return json(401, { error: "unauthorized" });

  const fetchJson = async (url: string) => {
    const r = await fetch(url, { redirect: "error", signal: AbortSignal.timeout(10000) });
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    return await r.json();
  };
  const result = await runAll({
    A, Metrics, B, BC, SC, D, X, C, fetchJson, now: () => Date.now(),
    rand: (n: number) => crypto.getRandomValues(new Uint8Array(n)),
    listUsers: async () => must(await db.rpc("bot_due_users")) ?? [],
    // Угоди всіх ботів користувача: спільні ліміти й монети, які тримають інші боти (account.mjs)
    accountState: async (uid: string) => {
      const d = new Date(); d.setUTCHours(0, 0, 0, 0);
      return {
        open: must(await db.from("bot_trades").select("bot_id,symbol,exchange").eq("user_id", uid).in("status", ["opening", "open"])) ?? [],
        today: must(await db.from("bot_trades").select("pnl").eq("user_id", uid).eq("status", "closed").gte("closed_at", d.toISOString())) ?? [],
      };
    },
    openedAfter: async (uid: string, symbols: string[], since: string) => must(await db.from("bot_trades").select("symbol,opened_at,created_at").eq("user_id", uid)
      .in("symbol", symbols).not("opened_at", "is", null).gte("opened_at", since).order("opened_at").limit(1000)) ?? [],
    secretsFor: async (uid: string, exchange: string) => {
      const data = must(await db.rpc("ex_secret_for", { p_uid: uid, p_exchange: exchange }));
      const k = Array.isArray(data) ? data[0] : data as any;
      return k?.api_key && k?.api_secret ? { key: k.api_key as string, secret: k.api_secret as string, status: k.status as string } : null;
    },
    makeExchange: (name: string, key: string, secret: string) => (name === "bybit"
      ? { ...bybit(key, secret), closedRange: closedRange({ host: BYBIT, key, secret, fetchFn: fetch }) } : binance(key, secret)),
    sleep: (ms: number) => new Promise((r) => setTimeout(r, ms)),
    marketNotional, closePosition,
    updateTrade: async (id: number, patch: Record<string, unknown>) => { must(await db.from("bot_trades").update({ ...patch, updated_at: new Date().toISOString() }).eq("id", id)); },
    // Оренда користувача на запуск (міграція 20261217060000_bot_run_lock.sql): накладені запуски не торгують паралельно
    lockUser: async (uid: string, ms: number) => must(await db.rpc("bot_lock_user", { p_uid: uid, p_ms: ms })) === true,
    unlockUser: async (uid: string) => { must(await db.rpc("bot_unlock_user", { p_uid: uid })); },
    // Читання й запис одного бота (рядок bot_due_users): лише його угоди, події, сигнали й стан
    forBot: ({ bot_id: id }: { bot_id: number }) => ({
      openTrades: async (uid: string) => must(await db.from("bot_trades").select("*").eq("bot_id", id).in("status", ["opening", "open"]).order("id")) ?? [],
      closedToday: async (uid: string) => {
        const d = new Date(); d.setUTCHours(0, 0, 0, 0);
        return must(await db.from("bot_trades").select("pnl,closed_at").eq("bot_id", id).eq("status", "closed").gte("closed_at", d.toISOString())) ?? [];
      },
      // угоди стратегій («Злам структури» і каталог) за останні дні (усі статуси: пауза, серія стопів, одна спроба на свічку)
      // і всі відкриті незалежно від віку (угода DCA може тривати довше за вікно)
      stratTrades: async (uid: string, since: string) => {
        const base = () => db.from("bot_trades").select("*").eq("bot_id", id).not("strategy", "is", null);
        const recent = must(await base().gte("created_at", since).order("id")) ?? [];
        const open = must(await base().in("status", ["opening", "open"]).order("id")) ?? [];
        const byId = new Map([...recent, ...open].map((r: { id: number }) => [r.id, r]));
        return [...byId.values()].sort((a: { id: number }, b: { id: number }) => a.id - b.id);
      },
      // запобіжники (guards.mjs): усі угоди бота, відкриті або закриті після since, і всі відкриті
      recentTrades: async (uid: string, since: string) => {
        const base = () => db.from("bot_trades").select("id,symbol,status,pnl,notional,lev,created_at,closed_at,plan").eq("bot_id", id);
        const made = must(await base().gte("created_at", since)) ?? [];
        const closed = must(await base().gte("closed_at", since)) ?? [];
        const open = must(await base().in("status", ["opening", "open"])) ?? [];
        return [...new Map([...made, ...closed, ...open].map((r: { id: number }) => [r.id, r])).values()];
      },
      // дочитування результатів (settle.mjs): закриті угоди стратегій без pnl і входи на тих самих монетах
      unsettled: async (uid: string, since: string) => must(await db.from("bot_trades").select("id,symbol,qty,plan,opened_at,created_at,closed_at").eq("bot_id", id)
        .eq("exchange", "bybit").eq("status", "closed").is("pnl", null).not("strategy", "is", null).gte("closed_at", since).order("closed_at", { ascending: false }).limit(200)) ?? [],
      lastOpenAt: async (uid: string) => {
        const r = must(await db.from("bot_trades").select("created_at").eq("bot_id", id).order("created_at", { ascending: false }).limit(1)) as { created_at: string }[];
        return r && r[0] ? Date.parse(r[0].created_at) : null;
      },
      insertTrade: async (row: Record<string, unknown>) => (must(await db.from("bot_trades").insert({ ...row, bot_id: id }).select("id").single()) as { id: number }).id,
      setStatus: async (uid: string, note: string) => { must(await db.from("bot_settings").update({ last_run_at: new Date().toISOString(), last_note: note }).eq("bot_id", id)); },
      // Журнал подій і пауза на просадці (міграція 20261219150000_bot_events_pause.sql); старі події (понад 30 днів) прибираємо
      addEvents: async (uid: string, list: Record<string, unknown>[]) => {
        must(await db.from("bot_events").insert(list.map((e) => ({ ...e, user_id: uid, bot_id: id }))));
        must(await db.from("bot_events").delete().eq("bot_id", id).lt("created_at", new Date(Date.now() - 30 * 864e5).toISOString()));
      },
      // автопауза збиткової стратегії (міграція 20261230040000_bot_losses.sql): її останні n угод із результатом, закриті після from
      stratClosed: async (uid: string, strategy: string, from: string | null, n: number) => {
        let q = db.from("bot_trades").select("pnl,closed_at").eq("bot_id", id).eq("strategy", strategy).eq("status", "closed").not("pnl", "is", null);
        if (from) q = q.gte("closed_at", from);
        return must(await q.order("closed_at", { ascending: false }).limit(n)) ?? [];
      },
      pauseStrat: async (uid: string, strategy: string, note: string) => { must(await db.rpc("bot_strat_pause", { p_uid: uid, p_bot: id, p_strategy: strategy, p_note: note })); },
      closedSince: async (uid: string, since: string) => must(await db.from("bot_trades").select("pnl,closed_at").eq("bot_id", id).eq("status", "closed").gte("closed_at", since)) ?? [],
      pauseBot: async (uid: string, note: string) => { must(await db.rpc("bot_pause", { p_uid: uid, p_note: note, p_bot: id })); },
      // Пам'ять заявок для «Пробою плотності» (міграція 20261220210000_bot_density.sql): пише лише сервер, bot_save її не чіпає
      loadWalls: async (uid: string) => ((must(await db.from("bot_settings").select("walls").eq("bot_id", id).limit(1)) as { walls: unknown }[])[0]?.walls ?? {}),
      // «Сторожить / Сетапи / Пропуски» (watch.mjs, міграція 20261223060000_bot_setups.sql): перший запис сигналу лишається, вхід — головніший за пропуск
      saveSetups: async (uid: string, list: Record<string, unknown>[], before: string) => {
        const key = { onConflict: "bot_id,strategy,symbol,sig" }, rows = list.map((x) => ({ ...x, user_id: uid, bot_id: id }));
        const skipped = rows.filter((x) => (x as any).outcome !== "entered"), entered = rows.filter((x) => (x as any).outcome === "entered");
        if (skipped.length) must(await db.from("bot_setups").upsert(skipped, { ...key, ignoreDuplicates: true }));
        if (entered.length) must(await db.from("bot_setups").upsert(entered, key));
        must(await db.from("bot_setups").delete().eq("bot_id", id).lt("created_at", before));
      },
      saveWatch: async (uid: string, watch: unknown) => { must(await db.from("bot_settings").update({ watch }).eq("bot_id", id)); },
      saveWalls: async (uid: string, walls: unknown) => { must(await db.from("bot_settings").update({ walls }).eq("bot_id", id)); },
    }),
  });
  // Звіт CFTC для сторінки (міграція 20261225010000_crowd.sql) — після торгівлі; власні збої ловить сам
  await refreshFunds({
    C, fetchJson, nowMs: Date.now(),
    loadFacts: async (key: string) => (must(await db.from("market_facts").select("data").eq("key", key).limit(1)) as { data: unknown }[])[0]?.data ?? null,
    saveFacts: async (key: string, data: unknown) => { must(await db.from("market_facts").upsert({ key, data, updated_at: new Date().toISOString() })); },
  });
  return json(200, { ok: true, users: result.length });
});
