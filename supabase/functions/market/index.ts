// Okavo Scope: збирач ринку 24/7 — плотності й статистика формацій. Лише читає публічні дані Bybit, нічого не торгує.
// Викликається розкладом pg_cron раз на хвилину (міграція *_market_schedule.sql) із секретом у заголовку x-market-secret;
// секрет лежить у Vault і перевіряється RPC market_cron_ok. verify_jwt = false (розклад не має JWT користувача).
// Логіка — у runner.mjs (тестується без Deno); тут лише зʼєднання.
// Розгортати ВСІ файли теки разом: index.ts, runner.mjs, market.mjs, history.mjs, mexc.mjs, density.js, formations.js, bos-config.js (список TRADFI).
import { createClient } from "npm:@supabase/supabase-js@2.45.4";
import { runMarket } from "./runner.mjs";
import "./density.js";
import "./formations.js";
import "./bos-config.js";

const G = globalThis as any;
const noSession = { persistSession: false, autoRefreshToken: false };
const env = (name: string): string => { const v = Deno.env.get(name); if (!v) throw new Error(`missing env ${name}`); return v; };
const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
const must = <T>(r: { data: T; error: { message: string } | null }): T => { if (r.error) throw new Error(r.error.message); return r.data; };

Deno.serve(async (req: Request) => {
  if (req.method !== "POST") return json(405, { error: "method not allowed" });
  const secret = req.headers.get("x-market-secret") ?? "";
  if (!/^[0-9a-f]{64}$/.test(secret)) return json(401, { error: "unauthorized" });
  const db = createClient(env("SUPABASE_URL"), env("SUPABASE_SERVICE_ROLE_KEY"), { auth: noSession });
  if ((await db.rpc("market_cron_ok", { p_secret: secret })).data !== true) return json(401, { error: "unauthorized" });

  const fetchJson = async (url: string) => {
    const r = await fetch(url, { redirect: "error", signal: AbortSignal.timeout(8000) });
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    return await r.json();
  };
  try {
    const report = await runMarket({
      Density: G.Density, Formations: G.Formations, TRADFI: G.BosConfig.TRADFI, fetchJson, now: () => Date.now(),
      sleep: (ms: number) => new Promise(r => setTimeout(r, ms)),
      getFact: async (key: string) => ((must(await db.from("market_public").select("data").eq("key", key).maybeSingle()) as { data: unknown } | null)?.data ?? null),
      setFact: async (key: string, data: unknown) => { must(await db.from("market_public").upsert({ key, data, updated_at: new Date().toISOString() })); },
      openSignals: async (style: string, since: number) => must(await db.from("formation_signals").select("*").eq("style", style)
        .or(`status.eq.open,t.gte.${Math.floor(since)}`).order("t", { ascending: false }).limit(1000)) ?? [],
      addSignals: async (rows: Record<string, unknown>[]) => { must(await db.from("formation_signals").upsert(rows, { onConflict: "id", ignoreDuplicates: true })); },
      closeSignals: async (rows: Record<string, unknown>[]) => { must(await db.from("formation_signals").upsert(rows, { onConflict: "id" })); },
      addBook: async (row: Record<string, unknown>) => { must(await db.from("book_history").upsert(row, { onConflict: "t" })); },
      refreshStats: async () => { must(await db.rpc("market_form_stats_refresh")); },
    });
    return json(200, { ok: true, ...report, errors: report.errors.length, first: report.errors[0] ?? null });
  } catch (e) {
    return json(502, { ok: false, error: String((e as Error)?.message ?? e).slice(0, 200) });
  }
});
