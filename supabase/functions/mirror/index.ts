// Okavo Scope: копія угод бота на другий демо-рахунок Bybit (вимкнено, доки власник сам не ввімкне) і ручні угоди демо-рахунку для графіка.
// Лише Bybit Demo: адреси зашиті в exchanges.ts. Розклад pg_cron раз на хвилину із секретом x-mirror-secret (RPC mirror_cron_ok), verify_jwt = false.
// Логіка — runner.mjs. Розгортати ВСІ файли теки: index.ts, runner.mjs, api.mjs, settle.mjs, exchanges.ts, sign.js (три останні — копії з bot).
import { createClient } from "npm:@supabase/supabase-js@2.45.4";
import { bybit, BYBIT } from "./exchanges.ts";
import { closedRange } from "./settle.mjs";
import { reads } from "./api.mjs";
import { runMirror } from "./runner.mjs";

const noSession = { persistSession: false, autoRefreshToken: false };
const env = (name: string): string => { const v = Deno.env.get(name); if (!v) throw new Error(`missing env ${name}`); return v; };
const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
const must = <T>(r: { data: T; error: { message: string } | null }): T => { if (r.error) throw new Error(r.error.message); return r.data; };
const SRC = "id,exchange,symbol,side,status,lev,qty,plan,opened_at,created_at,closed_at";

type Keys = { api_key?: string; api_secret?: string } | null;
const make = (k: Keys, marks: boolean) => {
  if (!k?.api_key || !k?.api_secret) return null;
  const a = { host: BYBIT, key: k.api_key, secret: k.api_secret, fetchFn: fetch }, ex = bybit(k.api_key, k.api_secret);
  // ключ другого рахунку відкликано — рахунок вимикається, а не пробує щохвилини
  const check = async () => { try { return await ex.check(); } catch (e) { if (marks && ex.invalid((e as { code: number }).code)) (e as { invalid?: boolean }).invalid = true; throw e; } };
  const positions = async () => { try { return await ex.positions(); } catch (e) { if (marks && ex.invalid((e as { code: number }).code)) (e as { invalid?: boolean }).invalid = true; throw e; } };
  return { ...ex, check, positions, ...reads(a), closedRange: closedRange(a) };
};

Deno.serve(async (req: Request) => {
  if (req.method !== "POST") return json(405, { error: "method not allowed" });
  const secret = req.headers.get("x-mirror-secret") ?? "";
  if (!/^[0-9a-f]{64}$/.test(secret)) return json(401, { error: "unauthorized" });
  const db = createClient(env("SUPABASE_URL"), env("SUPABASE_SERVICE_ROLE_KEY"), { auth: noSession });
  if ((await db.rpc("mirror_cron_ok", { p_secret: secret })).data !== true) return json(401, { error: "unauthorized" });
  const one = (d: unknown) => (Array.isArray(d) ? d[0] : d) as Keys;
  try {
    const report = await runMirror({
      now: () => Date.now(), sleep: (ms: number) => new Promise(r => setTimeout(r, ms)),
      accounts: async () => (must(await db.from("mirror_accounts").select("user_id,status,enabled,enabled_at,share")) ?? []).map((a: any) => ({ ...a, share: +a.share })),
      lock: async (uid: string) => must(await db.rpc("mirror_lock", { p_uid: uid })) === true,
      saveAccount: async (uid: string, p: Record<string, unknown>) => { must(await db.from("mirror_accounts").update(p).eq("user_id", uid)); },
      mainExchange: async (uid: string) => make(one(must(await db.rpc("ex_secret_for", { p_uid: uid, p_exchange: "bybit" }))), false),
      copyExchange: async (uid: string) => make(one(must(await db.rpc("mirror_secret_for", { p_uid: uid }))), true),
      openCopies: async (uid: string) => must(await db.from("mirror_trades").select("*").eq("user_id", uid).in("status", ["opening", "open"])) ?? [],
      sources: async (uid: string, ids: number[]) => {
        const open = must(await db.from("bot_trades").select(SRC).eq("user_id", uid).eq("status", "open")) ?? [];
        const rest = ids.filter(id => !open.some((t: any) => t.id === id));
        return rest.length ? [...open, ...(must(await db.from("bot_trades").select(SRC).eq("user_id", uid).in("id", rest)) ?? [])] : open;
      },
      copiedIds: async (uid: string, ids: number[]) => ids.length ? (must(await db.from("mirror_trades").select("source_id").eq("user_id", uid).in("source_id", ids)) ?? []).map((x: any) => x.source_id) : [],
      insertCopy: async (row: Record<string, unknown>) => (must(await db.from("mirror_trades").upsert(row, { onConflict: "user_id,source_id", ignoreDuplicates: true }).select("id")) as { id: number }[] | null)?.[0]?.id ?? null,
      updateCopy: async (id: number, p: Record<string, unknown>) => { must(await db.from("mirror_trades").update(p).eq("id", id)); },
      unsettledCopies: async (uid: string, since: string) => must(await db.from("mirror_trades").select("*").eq("user_id", uid).eq("status", "closed").is("pnl", null).gte("closed_at", since).limit(5)) ?? [],
      traders: async () => (must(await db.from("exchange_connections").select("user_id").eq("exchange", "bybit").eq("status", "active")) ?? []).map((x: any) => x.user_id),
      fillsUpto: async (uid: string) => (must(await db.from("manual_fills_state").select("upto").eq("user_id", uid).maybeSingle()) as { upto: string } | null)?.upto ?? null,
      setFillsUpto: async (uid: string, upto: string) => { must(await db.from("manual_fills_state").upsert({ user_id: uid, upto })); },
      botTrades: async (uid: string, since: string) => must(await db.from("bot_trades").select("symbol,opened_at,created_at,closed_at").eq("user_id", uid).in("status", ["opening", "open", "closed"])
        .or(`closed_at.is.null,closed_at.gte.${since}`).limit(1000)) ?? [],
      saveFills: async (rows: Record<string, unknown>[]) => { must(await db.from("manual_fills").upsert(rows, { onConflict: "user_id,id" })); },
    });
    return json(200, { ok: true, ...report });
  } catch (e) {
    return json(502, { ok: false, error: String((e as Error)?.message ?? e).slice(0, 200) });
  }
});
