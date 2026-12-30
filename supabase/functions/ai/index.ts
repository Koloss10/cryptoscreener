// Okavo Scope: розбір графіка ШІ (Gemini, безкоштовний ключ власника з Vault). Логіка — handler.mjs.
// verify_jwt = false лише на шлюзі: користувача й 2FA функція перевіряє сама ще до читання тіла запиту.
import { createClient } from "npm:@supabase/supabase-js@2.45.4";
import { handle } from "./handler.mjs";

const MAX_BODY_BYTES = 24000, TIMEOUT_MS = 30000;
const noSession = { persistSession: false, autoRefreshToken: false };
const env = (name: string): string => { const v = Deno.env.get(name); if (!v) throw new Error(`missing env ${name}`); return v; };

Deno.serve(async (req: Request) => {
  const auth = req.headers.get("Authorization") ?? "", token = auth.replace(/^Bearer\s+/i, "");
  const asUser = () => createClient(env("SUPABASE_URL"), env("SUPABASE_ANON_KEY"), { global: { headers: { Authorization: auth } }, auth: noSession });
  const admin = () => createClient(env("SUPABASE_URL"), env("SUPABASE_SERVICE_ROLE_KEY"), { auth: noSession });
  const rpc = async (name: string, args: Record<string, unknown>) => { const { data, error } = await admin().rpc(name, args); if (error) throw new Error(error.message); return data; };
  const out = await handle({
    method: req.method, origin: req.headers.get("Origin"),
    readBody: async () => { const t = await req.text(); if (t.length > MAX_BODY_BYTES) return null; try { return JSON.parse(t); } catch { return null; } },
  }, {
    allowedOrigins: ["https://koloss10.github.io"],
    userId: async () => { if (!token) return null; const { data, error } = await asUser().auth.getUser(token); return error ? null : data?.user?.id ?? null; },
    mfaOk: async () => { const { data, error } = await asUser().rpc("mfa_ok_now"); if (error) throw new Error(error.message); return data === true; },
    keyFor: (uid: string) => rpc("ai_secret_for", { p_uid: uid }),
    claim: (uid: string, max: number) => rpc("ai_claim", { p_uid: uid, p_day_max: max }),
    gemini: async (model: string, key: string, body: unknown) => {
      try {
        const r = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`, {
          method: "POST", headers: { "content-type": "application/json", "x-goog-api-key": key }, body: JSON.stringify(body), signal: AbortSignal.timeout(TIMEOUT_MS) });
        return { status: r.status, body: await r.json().catch(() => ({})) };
      } catch { return { status: 503, body: {} }; }
    },
  });
  return new Response(out.body === undefined ? null : JSON.stringify(out.body), { status: out.status, headers: { ...out.headers, ...(out.body === undefined ? {} : { "content-type": "application/json" }) } });
});
