// Okavo Scope: серверні алерти 24/7 з доставкою в Telegram. Лише читає публічні дані бірж, нічого не торгує.
// Викликається розкладом pg_cron раз на хвилину (міграція *_alerts_schedule.sql) із секретом у заголовку x-alerts-secret;
// секрет лежить у Vault і перевіряється RPC alert_cron_ok. verify_jwt = false (розклад не має JWT користувача).
// Логіка — у runner.mjs / market.mjs / alert-rules.js (тестуються без Deno); тут лише зʼєднання.
// Розгортати ВСІ файли теки разом: index.ts, runner.mjs, market.mjs, alert-rules.js, metrics.js, density.js, row-extras.js.
import { createClient } from "npm:@supabase/supabase-js@2.45.4";
import { runAlerts } from "./runner.mjs";
import "./alert-rules.js";
import "./metrics.js";
import "./density.js";
import "./row-extras.js";

const G = globalThis as any;
const noSession = { persistSession: false, autoRefreshToken: false };
const env = (name: string): string => { const v = Deno.env.get(name); if (!v) throw new Error(`missing env ${name}`); return v; };
const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
const must = <T>(r: { data: T; error: { message: string } | null }): T => { if (r.error) throw new Error(r.error.message); return r.data; };

Deno.serve(async (req: Request) => {
  if (req.method !== "POST") return json(405, { error: "method not allowed" });
  const secret = req.headers.get("x-alerts-secret") ?? "";
  if (!/^[0-9a-f]{64}$/.test(secret)) return json(401, { error: "unauthorized" });
  const db = createClient(env("SUPABASE_URL"), env("SUPABASE_SERVICE_ROLE_KEY"), { auth: noSession });
  if ((await db.rpc("alert_cron_ok", { p_secret: secret })).data !== true) return json(401, { error: "unauthorized" });

  const fetchJson = async (url: string) => {
    const r = await fetch(url, { redirect: "error", signal: AbortSignal.timeout(10000) });
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    return await r.json();
  };
  const report = await runAlerts({
    AlertRules: G.AlertRules, Metrics: G.Metrics, Density: G.Density, RowExtras: G.RowExtras, fetchJson, now: () => Date.now(),
    listRules: async () => must(await db.rpc("alert_due")) ?? [],
    pendingTests: async () => ((must(await db.from("alert_telegram").select("user_id").not("test_requested_at", "is", null)) ?? []) as { user_id: string }[]).map(r => r.user_id),
    saveRule: async (id: number, patch: Record<string, unknown>) => { must(await db.from("alert_rules").update(patch).eq("id", id)); },
    insertEvents: async (rows: Record<string, unknown>[]) => { must(await db.from("alert_events").insert(rows)); },
    getState: async (key: string) => ((must(await db.from("alert_market_state").select("value").eq("key", key).maybeSingle()) as { value: unknown } | null)?.value ?? null),
    recentForms: async (since: number) => must(await db.from("formation_signals").select("id,symbol,type,side,style,t,entry,stop,take").gte("t", since)
      .order("t", { ascending: false }).order("id").limit(1000)) ?? [],
    setState: async (key: string, value: unknown) => { must(await db.from("alert_market_state").upsert({ key, value, updated_at: new Date().toISOString() })); },
    tgFor: async (uid: string) => { const d = must(await db.rpc("alert_tg_for", { p_uid: uid })); return Array.isArray(d) ? d[0] ?? null : d; },
    tgResult: async (uid: string, ok: boolean, error: string | null, wasTest: boolean) => {
      const patch: Record<string, unknown> = ok ? { last_ok_at: new Date().toISOString(), last_error: null } : { last_error: error };
      if (wasTest) patch.test_requested_at = null;
      must(await db.from("alert_telegram").update(patch).eq("user_id", uid));
    },
    // Токен іде лише в адресу запиту до Telegram; у помилках і журналах його немає
    sendTelegram: async (token: string, chat: string, text: string) => {
      const r = await fetch(`https://api.telegram.org/bot${token}/sendMessage`, {
        method: "POST", headers: { "content-type": "application/json" }, redirect: "error", signal: AbortSignal.timeout(10000),
        body: JSON.stringify({ chat_id: chat, text, disable_web_page_preview: true }),
      });
      if (!r.ok) {
        const j = await r.json().catch(() => null) as { description?: string } | null;
        throw new Error(`Telegram ${r.status}${j?.description ? `: ${String(j.description).replaceAll(token, "…").slice(0, 120)}` : ""}`);
      }
    },
  });
  // Старі події (понад 7 днів) прибираються раз на годину
  if (new Date().getUTCMinutes() === 0) await db.from("alert_events").delete().lt("created_at", new Date(Date.now() - 7 * 864e5).toISOString());
  return json(200, { ok: true, ...report, errors: report.errors.length });
});
