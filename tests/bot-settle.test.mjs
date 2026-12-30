// Дочитування результатів угод бота з біржі (supabase/functions/bot/settle.mjs)
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { resultOf, closedRange, settle, needQty, KEEP_MS } from '../supabase/functions/bot/settle.mjs';

const MIN = 60e3, NOW = Date.parse('2026-12-23T05:01:06Z');     // хвилина не кратна 15
const iso = m => new Date(NOW - m * MIN).toISOString();
const tr = (id, sym, openAgo, closeAgo, o = {}) => ({ id, symbol: sym, qty: 10, opened_at: iso(openAgo), created_at: iso(openAgo), closed_at: iso(closeAgo), plan: {}, ...o });

function world(trades, records, { entries = trades, now = NOW } = {}) {
    const saved = new Map(), asked = [];
    const ex = { closedRange: async (sym, a, b) => { asked.push([sym, a, b]); const r = records[sym]; if (r instanceof Error) throw r; return (r || []).filter(x => x.t >= a && x.t <= b); } };
    const deps = { unsettled: async () => trades, openedAfter: async () => entries, updateTrade: async (id, p) => { saved.set(id, p); } };
    return { saved, asked, run: () => settle('u1', ex, deps, now) };
}

test('resultOf: сума за проміжок, середня ціна за кількістю, неповні записи позначено', () => {
    const list = [{ t: 5, pnl: 1, q: 1, px: 100 }, { t: 6, pnl: -3, q: 3, px: 96 }, { t: 10, pnl: 50, q: 9, px: 1 }];
    assert.deepEqual(resultOf(list, { from: 5, to: 10, qty: 4 }), { pnl: -2, exit: 97, fee: null, full: true });
    assert.equal(resultOf(list, { from: 5, to: 6, qty: 4 }).full, false);
    assert.equal(resultOf(list, { from: 11 }), null);
    assert.equal(needQty({ qty: '2', plan: { tpQty: 5 } }), 5);
});

test('угода без результату отримує його наступного запуску', async () => {
    const w = world([tr(1, 'APTUSDT', 3, 1)], { APTUSDT: [{ t: NOW - MIN + 2000, pnl: -0.14, q: 10, px: 0.34 }] });
    assert.deepEqual(await w.run(), { n: 1, sum: -0.14 });
    assert.deepEqual(w.saved.get(1), { pnl: -0.14, exit: 0.34, fee: null });
});

test('дві угоди поспіль на одній монеті не отримують чужого результату', async () => {
    const a = tr(1, 'APTUSDT', 5, 4), b = tr(2, 'APTUSDT', 3, 2);
    const w = world([a, b], { APTUSDT: [{ t: NOW - 4 * MIN + 1500, pnl: -1, q: 10, px: 1 }, { t: NOW - 2 * MIN + 1500, pnl: 2, q: 10, px: 1 }] });
    await w.run();
    assert.equal(w.saved.get(1).pnl, -1); assert.equal(w.saved.get(2).pnl, 2);
    // наступна угода вже має результат: вона все одно обмежує проміжок попередньої
    const c = world([a], { APTUSDT: [{ t: NOW - 2 * MIN + 1500, pnl: 2, q: 10, px: 1 }] }, { entries: [a, b] });
    assert.equal((await c.run()).n, 0);
});

test('частковий запис: чекаємо решту, за годину беремо те, що є; запису немає — нічого не вигадуємо', async () => {
    const part = t => ({ APTUSDT: [{ t, pnl: 0.5, q: 4, px: 1 }] });
    assert.equal((await world([tr(1, 'APTUSDT', 3, 1)], part(NOW - MIN)).run()).n, 0);
    const at = Date.parse('2026-12-23T05:00:06Z');
    assert.equal((await world([tr(1, 'APTUSDT', 95, 90)], part(NOW - 90 * MIN), { now: at }).run()).n, 1);
    assert.equal((await world([tr(1, 'APTUSDT', 3, 1)], {}).run()).n, 0);
});

test('давні угоди — раз на 15 хв; збій однієї монети не заважає іншим', async () => {
    const old = [tr(1, 'APTUSDT', 900, 890)], rec = { APTUSDT: [{ t: NOW - 890 * MIN, pnl: -1, q: 10, px: 1 }] };
    const w = world(old, rec);
    assert.equal((await w.run()).n, 0); assert.equal(w.asked.length, 0);
    assert.equal((await world(old, rec, { now: Date.parse('2026-12-23T05:00:06Z') }).run()).n, 1);
    const f = world([tr(1, 'APTUSDT', 3, 1), tr(2, 'BNBUSDT', 3, 1)], { APTUSDT: new Error('timeout'), BNBUSDT: [{ t: NOW - MIN, pnl: 1, q: 10, px: 1 }] });
    const r = await f.run();
    assert.equal(r.n, 1); assert.match(r.error.message, /timeout/);
    assert.ok(KEEP_MS < 7 * 864e5);
});

test('closedRange: лише передана адреса, підпис, усі сторінки; відмова біржі — виняток', async () => {
    const urls = [];
    const page = (list, cursor) => ({ ok: true, status: 200, json: async () => ({ retCode: 0, result: { list, nextPageCursor: cursor } }) });
    const row = { updatedTime: '7', closedPnl: '-0.1', closedSize: '10', avgExitPrice: '0.34', openFee: '0.02', closeFee: '0.03' };
    const get = closedRange({ host: 'https://api-demo.bybit.com', key: 'k', secret: 's', now: () => 1000,
        fetchFn: async (u, o) => { urls.push(u); assert.match(o.headers['X-BAPI-SIGN'], /^[0-9a-f]{64}$/); return page([row], urls.length === 1 ? 'c%3A2' : ''); } });
    assert.deepEqual(await get('APTUSDT', 1, 9), [1, 2].map(() => ({ t: 7, pnl: -0.1, q: 10, px: 0.34, fee: 0.05 })));
    assert.match(urls[0], /^https:\/\/api-demo\.bybit\.com\/v5\/position\/closed-pnl\?category=linear&symbol=APTUSDT&startTime=1&endTime=9&limit=100$/);
    assert.match(urls[1], /cursor=c%3A2$/);
    const bad = closedRange({ host: 'h', key: 'k', secret: 's', fetchFn: async () => ({ ok: true, status: 200, json: async () => ({ retCode: 10006, retMsg: 'rate limit' }) }) });
    await assert.rejects(bad('APTUSDT', 1, 9), /rate limit/);
});

test('index.ts: дочитування підключено до Bybit Demo і бази', () => {
    const ts = fs.readFileSync(new URL('../supabase/functions/bot/index.ts', import.meta.url), 'utf8');
    assert.match(ts, /closedRange: closedRange\(\{ host: BYBIT,/);
    assert.match(ts, /unsettled:/); assert.match(ts, /openedAfter:/); assert.match(ts, /sleep:/);
    assert.match(ts, /\(23\):[\s\S]*settle\.mjs/);
});

test('комісія: сума за записами; хоч один без неї — null, а не нуль', () => {
    const x = fee => ({ t: 6, pnl: -1, q: 1, px: 10, ...(fee === undefined ? {} : { fee }) });
    assert.equal(resultOf([x(0.1), x(0.2)], { from: 5 }).fee, 0.3);
    assert.equal(resultOf([x(0.1), x(null)], { from: 5 }).fee, null);
    assert.equal(resultOf([x(0.1), x()], { from: 5 }).fee, null);
});
