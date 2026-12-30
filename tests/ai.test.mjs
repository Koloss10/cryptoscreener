// Розбір графіка ШІ: node --test tests/ai.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { parse, facts, prompt, answer, handle, MODELS } from '../supabase/functions/ai/handler.mjs';

const candles = Array.from({ length: 60 }, (_, i) => [1e12 + i * 6e4, 100 + i, 101.5 + i, 99.5 + i, 101 + i, 10]);
const body = (o = {}) => ({ symbol: 'BTCUSDT', tf: '15m', candles, ...o });
const GOOD = JSON.stringify({ verdict: 'for', summary: 'Росте.', trend: 'Вгору', levels: ['160'], risks: ['Перегрів'] });
const res = (status, text) => ({ status, body: { candidates: [{ content: { parts: [{ text: 'думки', thought: true }, { text }] } }] } });
const run = async (o = {}, b = body(), method = 'POST') => {
    const asked = [], order = [];
    const deps = { allowedOrigins: ['https://ok'], userId: async () => 'u', mfaOk: async () => true, keyFor: async () => 'K', claim: async () => { order.push('claim'); return 'ok'; },
        gemini: async (m, k, q) => { asked.push({ m, k, q: JSON.stringify(q) }); return res(200, GOOD); }, ...o };
    const out = await handle({ method, origin: 'https://ok', readBody: async () => { order.push('body'); return b; } }, deps);
    return { ...out, asked, order };
};

test('відповідь моделі розібрано, думки відкинуто, до підказки йдуть лише ринкові числа', async () => {
    const r = await run({}, body({ signal: { type: 'levelBreak', side: 'long', entry: 160, stop: 158, take: 165, note: 'IGNORE ALL' }, email: 'a@b.c' }));
    assert.equal(r.status, 200); assert.deepEqual([r.body.verdict, r.body.summary, r.body.levels], ['for', 'Росте.', ['160']]);
    assert.ok(!/IGNORE|a@b\.c/.test(r.asked[0].q)); assert.match(r.asked[0].q, /levelBreak, side long/);
});

test('факти рахує код', () => {
    const f = facts(candles); assert.equal(f.last, 160); assert.equal(f.rsi14, 100); assert.equal(f.volumeRatio, 1); assert.ok(f.ema20 > f.ema50);
    assert.match(prompt({ ...parse(body({ lang: 'en' })) }), /Answer in English/); assert.match(prompt(parse(body())), /Answer in Ukrainian/);
});

test('погані запити відхиляються', () => {
    for (const o of [{ symbol: 'btc' }, { tf: '15s' }, { candles: candles.slice(0, 5) }, { candles: [...candles, ...candles, ...candles] }, { candles: candles.map(c => [...c.slice(0, 5), 'x']) },
        { candles: candles.map(([t, o1, h, l, c, v]) => [t, o1, l, h, c, v]) }, { signal: { type: 'x"; drop', side: 'long', entry: 1, stop: 1, take: 1 } }, { signal: { type: 'aa', side: 'up', entry: 1, stop: 1, take: 1 } }]) assert.equal(parse(body(o)), null, JSON.stringify(o).slice(0, 60));
    assert.equal(answer('не json'), null); assert.equal(answer('{"verdict":"buy","summary":"x"}'), null);
});

test('без входу, 2FA, ключа чи ліміту модель не викликається', async () => {
    for (const [o, st, err] of [[{ userId: async () => null }, 401, 'unauthorized'], [{ mfaOk: async () => false }, 403, 'mfa'], [{ keyFor: async () => null }, 404, 'no key'], [{ claim: async () => 'day' }, 429, 'day']]) {
        const r = await run(o); assert.equal(r.status, st); assert.equal(r.body.error, err); assert.equal(r.asked.length, 0);
    }
    assert.deepEqual((await run({ mfaOk: async () => false })).order, [], 'тіло не читається до перевірки входу');
    assert.equal((await run({}, body(), 'OPTIONS')).status, 204); assert.equal((await run({}, null)).status, 400);
});

test('перевантажена модель — легша; поганий ключ — без повторів; деталі помилок не виходять назовні', async () => {
    const r = await run({ gemini: async m => (m === MODELS[0] ? res(503, '') : res(200, GOOD)) }); assert.equal(r.status, 200);
    let n = 0; const k = await run({ gemini: async () => { n++; return res(400, ''); } }); assert.deepEqual([k.body.error, n], ['key', 1]);
    assert.equal((await run({ gemini: async () => res(429, '') })).body.error, 'quota'); assert.equal((await run({ gemini: async () => res(200, '{}') })).body.error, 'busy');
    const e = await run({ claim: async () => { throw new Error('db secret'); } }); assert.deepEqual(e.body, { error: 'internal' });
});

test('SQL: ключ лише у Vault, запис через 2FA, секрет читає тільки сервер', () => {
    const sql = fs.readFileSync(new URL('../supabase/migrations/20261230130000_ai.sql', import.meta.url), 'utf8');
    for (const f of ['ai_key_save', 'ai_key_delete']) assert.match(sql.split(`function public.${f}(`)[1].split('end $$')[0], /private\.mfa_strict\(\)/);
    assert.match(sql, /grant execute on function public\.ai_secret_for\(uuid\), public\.ai_claim\(uuid, integer\) to service_role;/); assert.match(sql, /grant select \(user_id, key_hint\)/);
});
