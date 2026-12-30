// Розбір графіка ШІ: перевірка запиту, підказка для моделі, розбір відповіді. Без Deno й мережі: усе через deps. Тести: tests/ai.test.mjs.
// До Google ідуть лише публічні ринкові числа (монета, свічки, рівні формації) — без пошти, угод і будь-яких даних користувача.
export const DAY_MAX = 40, MIN_BARS = 30, MAX_BARS = 120;
export const MODELS = ['gemini-flash-latest', 'gemini-flash-lite-latest'];     // перша перевантажена — пробуємо легшу
const TF = /^\d{1,2}[mhdwM]$/;
const VERDICTS = ['for', 'against', 'wait'];
const TEXT_MAX = 600, LIST_MAX = 6;

const pos = v => typeof v === 'number' && Number.isFinite(v) && v > 0;
const round = v => +v.toPrecision(5);

// Лише відомі поля й правильні числа; будь-який вільний текст від клієнта до підказки не потрапляє
export function parse(b) {
    if (!b || typeof b !== 'object' || !/^[A-Z0-9]{2,20}USDT$/.test(b.symbol) || !TF.test(b.tf) || !Array.isArray(b.candles)) return null;
    if (b.candles.length < MIN_BARS || b.candles.length > MAX_BARS) return null;
    const cs = b.candles.map(c => (Array.isArray(c) && c.length === 6 ? c : []));
    if (!cs.every(([t, o, h, l, c, v]) => pos(t) && pos(o) && pos(h) && pos(l) && pos(c) && Number.isFinite(v) && v >= 0 && h >= Math.max(o, c, l) && l <= Math.min(o, c))) return null;
    const s = b.signal, ok = s && /^[a-zA-Z]{2,24}$/.test(s.type) && ['long', 'short'].includes(s.side) && [s.entry, s.stop, s.take].every(pos);
    if (s && !ok) return null;
    return { symbol: b.symbol, tf: b.tf, candles: cs, signal: s ? { type: s.type, side: s.side, entry: s.entry, stop: s.stop, take: s.take } : null, lang: b.lang === 'en' ? 'en' : 'uk' };
}

// Факти рахує код, а не модель: вона лише пояснює
export function facts(cs) {
    const n = cs.length, close = cs.map(c => c[4]), last = close[n - 1];
    const ema = p => close.reduce((e, v) => e + (v - e) * 2 / (p + 1), close[0]);
    const tr = cs.slice(1).map((c, i) => Math.max(c[2] - c[3], Math.abs(c[2] - close[i]), Math.abs(c[3] - close[i])));
    const avg = a => a.reduce((s, v) => s + v, 0) / a.length;
    const d = close.slice(1).map((v, i) => v - close[i]).slice(-14), up = avg(d.map(v => Math.max(v, 0))), dn = avg(d.map(v => Math.max(-v, 0)));
    const vols = cs.map(c => c[5]), base = avg(vols.slice(-21, -1));
    return { last: round(last), high: round(Math.max(...cs.map(c => c[2]))), low: round(Math.min(...cs.map(c => c[3]))), ema20: round(ema(20)), ema50: round(ema(50)), atrPct: round(avg(tr.slice(-14)) / last * 100),
        rsi14: round(up + dn ? 100 * up / (up + dn) : 50), volumeRatio: round(base ? vols[n - 1] / base : 0), changePct: round((last / close[0] - 1) * 100) };
}

export function prompt(r) {
    const s = r.signal;
    return `You explain a crypto futures chart to a beginner. Answer in ${r.lang === 'en' ? 'English' : 'Ukrainian'}, short simple sentences, no jargon without explanation.
Use ONLY the numbers below. Do not invent news, order book or other data. Never promise profit. If the picture is unclear, say so and use verdict "wait".
Fields: summary — 2–3 sentences with the reason for the verdict; trend — one sentence; levels — up to 4 items like "price — why it matters"; risks — up to 3 items.
Market: ${r.symbol}, timeframe ${r.tf}, ${r.candles.length} candles, oldest first, the last one may be unfinished.
Computed facts: ${JSON.stringify(facts(r.candles))}
${s ? `Detected pattern: ${s.type}, side ${s.side}, entry ${round(s.entry)}, stop ${round(s.stop)}, take ${round(s.take)}. Judge it: verdict "for" = the chart supports this trade, "against" = it contradicts.` : 'No pattern was detected. Verdict: "for" = upward bias, "against" = downward bias, "wait" = unclear.'}
Candles [open,high,low,close,volume]:
${r.candles.map(c => c.slice(1).map(round).join(',')).join('\n')}`;
}
const str = { type: 'STRING' }, list = { type: 'ARRAY', items: str };
export const SCHEMA = { type: 'OBJECT', required: ['verdict', 'summary', 'trend', 'levels', 'risks'], properties: { verdict: { type: 'STRING', enum: VERDICTS }, summary: str, trend: str, levels: list, risks: list } };

export function answer(text) {
    let o;
    try { o = JSON.parse(text); } catch (e) { return null; }
    if (!o || !VERDICTS.includes(o.verdict) || typeof o.summary !== 'string' || !o.summary.trim()) return null;
    const t = v => (typeof v === 'string' ? v.trim().slice(0, TEXT_MAX) : ''), l = v => (Array.isArray(v) ? v.map(t).filter(Boolean).slice(0, LIST_MAX) : []);
    return { verdict: o.verdict, summary: t(o.summary), trend: t(o.trend), levels: l(o.levels), risks: l(o.risks) };
}

async function ask(r, key, deps) {
    let status = 0;
    for (const model of MODELS) {
        const res = await deps.gemini(model, key, { contents: [{ role: 'user', parts: [{ text: prompt(r) }] }], generationConfig: { temperature: 0.3, maxOutputTokens: 4096, responseMimeType: 'application/json', responseSchema: SCHEMA } });
        status = res.status;
        if (res.status === 200) {
            const parts = (((res.body.candidates || [])[0] || {}).content || {}).parts || [], a = answer(parts.filter(p => !p.thought).map(p => p.text || '').join(''));
            if (a) return { ok: true, ...a };
            continue;
        }
        if ([400, 401, 403].includes(res.status)) return { status: 502, error: 'key' };      // ключ не підходить: інша модель не допоможе
    }
    return { status: 502, error: status === 429 ? 'quota' : 'busy' };
}

const cors = (origin, allowed) => (origin && allowed.includes(origin)
    ? { 'access-control-allow-origin': origin, vary: 'Origin', 'access-control-allow-headers': 'authorization, x-client-info, apikey, content-type', 'access-control-allow-methods': 'POST, OPTIONS' } : { vary: 'Origin' });
export async function handle(req, deps) {
    const headers = cors(req.origin, deps.allowedOrigins), reply = (status, body) => ({ status, body, headers });
    if (req.method === 'OPTIONS') return reply(204);
    if (req.method !== 'POST') return reply(405, { error: 'method' });
    try {
        const uid = await deps.userId();
        if (!uid) return reply(401, { error: 'unauthorized' });
        if (!(await deps.mfaOk())) return reply(403, { error: 'mfa' });
        const r = parse(await req.readBody());
        if (!r) return reply(400, { error: 'bad request' });
        const key = await deps.keyFor(uid);
        if (!key) return reply(404, { error: 'no key' });
        const claim = await deps.claim(uid, DAY_MAX);
        if (claim !== 'ok') return reply(429, { error: claim });
        const out = await ask(r, key, deps);
        return out.ok ? reply(200, out) : reply(out.status, { error: out.error });
    } catch (e) {
        console.error('ai failed:', e && e.message);
        return reply(500, { error: 'internal' });
    }
}
