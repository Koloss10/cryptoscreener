// Тести «Усереднення» (DCA) на серверному боті (bos-runner.mjs + dca-live.mjs) з підробленими біржею й базою:
// node --test tests/
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import { runAll } from '../supabase/functions/bot/runner.mjs';
import * as DL from '../supabase/functions/bot/dca-live.mjs';
const require = createRequire(import.meta.url);
const A = require('../js/trade/assist-core.js');
const Metrics = require('../js/shell/metrics.js');
const B = require('../js/trade/bos-core.js');
const BC = require('../js/trade/bos-config.js');
const SC = require('../js/trade/strat-core.js');
const X = require('../js/trade/scan-core.js');
const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const T0 = Date.UTC(2026, 11, 20, 10, 0, 30);
const r2 = v => Math.round(v * 100) / 100;

// Профілі DCA без стопу (як у конструкторі); для перевірки шляху зі стопом — та сама стратегія зі стопом sl % від першого входу
const withSl = sl => ({ ...SC, profile: (id, p) => (id === SC.DCA_ID ? { ...SC.profile(id, p), sl } : SC.profile(id, p)) });

function world({ p = 'calm', symbols = ['ZZZUSDT'], trades = [], maxOpen = 2, maxHoldH = 24, sl = 0, scan, own } = {}) {
    const db = { trades: trades.map((t, i) => ({ id: i + 1, ...t })), status: null, nextId: 100, events: [] };
    const calls = { orders: [], closes: [], stops: [], limits: [], cancels: [] };
    const orders = new Map();
    const fail = { cancel: new Set(), limit: null, stop: false };
    let pos = [], now = T0;
    const ex = {
        positions: async () => pos.map(x => ({ ...x })),
        byLink: async (s, link) => (orders.has(link) ? { ...orders.get(link), link } : null),
        filt: async () => ({ step: 0.001, minQty: 0.001, minN: 5, tick: 0.01 }),
        tradingStop: async (s, o) => {
            calls.stops.push({ s, ...o });
            if (fail.stop) { const e = new Error('stop rejected'); e.expose = true; throw e; }
            pos = pos.map(x => (x.symbol === s ? { ...x, sl: o.sl } : x));
        },
        limit: async (s, side, qty, px, link, ro) => {
            calls.limits.push({ s, side, qty, px, link, ro });
            if (fail.limit === link) { fail.limit = null; throw new Error('network'); }
            if (orders.has(link)) { const e = new Error('dup'); e.code = 110072; throw e; }
            orders.set(link, { s, side, qty, price: px, ro, status: 'New' });
            return { link };
        },
        cancel: async (s, link) => {
            calls.cancels.push(link);
            if (fail.cancel.has(link)) throw new Error('timeout');
            const o = orders.get(link);
            if (o && o.status === 'New') orders.set(link, { ...o, status: 'Cancelled' });
        },
        closedPnl: async () => [{ t: now + 1e9, pnl: 1.4, q: 1e6, px: 101.5 }],
    };
    const deps = {
        A, Metrics, B, BC, SC: sl > 0 ? withSl(sl) : SC, X, now: () => now, rand: n => new Uint8Array(n).fill(171),
        fetchJson: async url => {
            if (url.includes('/kline')) return { retCode: 0, result: { list: [] } };
            return { retCode: 0, result: { list: symbols.map(symbol => ({ symbol, lastPrice: '100', turnover24h: '9e8', lowPrice24h: '99', highPrice24h: '103', price24hPcnt: '0.01' })) } };
        },
        listUsers: async () => [{ user_id: 'u1', settings: { enabled: true, exchange: 'bybit', symbols, deposit: 1000, riskPct: 1, lev: 3, maxOpen, maxHoldH, strat: { dca: { p, live: true, ...(own ? { own } : {}), ...(scan ? { scan: { on: true, ...scan } } : {}) } } } }],
        openTrades: async () => db.trades.filter(t => t.status === 'opening' || t.status === 'open').map(t => ({ ...t })),
        stratTrades: async () => db.trades.filter(t => t.strategy).map(t => ({ ...t })),
        closedToday: async () => [], lastOpenAt: async () => null,
        secretsFor: async () => ({ key: 'k', secret: 's', status: 'active' }),
        makeExchange: () => ex,
        marketNotional: async (e, symbol, side, notional, lev, link) => {
            calls.orders.push({ symbol, side, notional, lev, link });
            const qty = Math.floor(notional / 100 * 1000 + 1e-9) / 1000;
            pos = [...pos, { symbol, amt: qty, entry: 100, sl: 0 }];
            return { qty, price: 100, status: 'Filled', link };
        },
        closePosition: async (e, symbol, link) => { calls.closes.push({ symbol, link }); pos = pos.filter(x => x.symbol !== symbol); return { price: 100 }; },
        insertTrade: async row => { const id = db.nextId++; db.trades.push({ id, ...row, created_at: new Date(now).toISOString() }); return id; },
        updateTrade: async (id, patch) => { Object.assign(db.trades.find(t => t.id === id), patch); },
        setStatus: async (uid, note) => { db.status = note; },
        addEvents: async (uid, list) => { db.events.push(...list); },
        lockUser: async () => true, unlockUser: async () => {},
    };
    // виконати страхувальний ордер k: позиція більшає, середня — за біржею
    const fillRung = (t, k) => {
        const link = t.link + 'd' + k, o = orders.get(link);
        orders.set(link, { ...o, status: 'Filled' });
        pos = pos.map(x => (x.symbol === t.symbol ? { ...x, amt: +(x.amt + o.qty).toFixed(3), entry: (x.amt * x.entry + o.qty * o.price) / (x.amt + o.qty) } : x));
    };
    const fillTp = t => { orders.set(t.plan.tpLink, { ...orders.get(t.plan.tpLink), status: 'Filled' }); pos = pos.filter(x => x.symbol !== t.symbol); };
    return { db, calls, deps, ex, orders, fail, fillRung, fillTp, setPos: f => { pos = f(pos); }, later: ms => { now += ms; } };
}

test('розмір угоди: найгірший випадок (усі докупівлі, потім стоп) не більший за ризик бота; ордери лише до стопу', () => {
    for (const p of SC.PROFS) {
        const pr = { ...SC.profile('dca', p), sl: { calm: 12, mid: 20, agro: 25 }[p] }, z = SC.dcaSize(pr, 1000, 1, 100);
        assert.ok(z.budget <= 100 + 1e-9);
        assert.ok(z.rungs.every(r => r.dev < pr.sl), p);
        // перевірка прямим розрахунком: перший ордер first, страхувальні first × v за своїми цінами, вихід за стопом
        const e0 = 100, slPx = e0 * (1 - pr.sl / 100), first = z.budget / z.sumV;
        const loss = first * (1 - slPx / e0) + z.rungs.reduce((a, r) => a + first * r.v * (1 - slPx / (e0 * (1 - r.dev / 100))), 0);
        assert.ok(loss <= 1000 * 0.01 + 1e-9, `${p}: ${loss}`);
    }
    // без стопу (профілі за замовчуванням): у найгіршому випадку втрачається весь бюджет, тож він = ризик бота; ставляться всі ордери
    for (const p of SC.PROFS) {
        const pr = SC.profile('dca', p), z = SC.dcaSize(pr, 1000, 1, 100);
        assert.equal(pr.sl, 0); assert.equal(z.lossFrac, 1); assert.equal(z.rungs.length, pr.so); assert.ok(Math.abs(z.budget - 10) < 1e-9);
    }
    assert.deepEqual(SC.normLive({ dca: { p: 'calm', live: true } }), { dca: { p: 'calm', live: true } });
    assert.ok(!SC.LIVE_IDS.includes('dca'), 'DCA не за сигналом: окремий шлях');
});

test('вхід: запис до ордера, перший ордер ринком, стоп від входу, драбина лімітами нижче, тейк reduceOnly від середньої', async () => {
    const w = world({ sl: 12 });
    await runAll(w.deps);
    assert.equal(w.calls.orders.length, 1, w.db.status);
    const t = w.db.trades[0], pr = withSl(12).profile('dca', 'calm');
    assert.equal(t.strategy, 'dca'); assert.equal(t.status, 'open'); assert.equal(t.plan.kind, 'dca');
    assert.equal(w.calls.orders[0].notional, 18.53); assert.equal(w.calls.orders[0].side, 'BUY');
    assert.deepEqual(w.calls.stops.map(x => x.sl), [r2(100 * (1 - pr.sl / 100))]);
    const rungs = w.calls.limits.filter(x => !x.ro);
    assert.deepEqual(rungs.map(x => x.link), [1, 2, 3, 4].map(k => t.link + 'd' + k));
    assert.deepEqual(rungs.map(x => x.px), [98.5, 96.4, 93.46, 89.34]);
    assert.ok(rungs.every(x => x.side === 'BUY' && x.px > 88));
    assert.equal(rungs[0].qty, Math.floor(18.53 / 98.5 * 1000) / 1000);           // перший страхувальний — як перший ордер
    const tp = w.calls.limits.filter(x => x.ro);
    assert.deepEqual(tp.map(x => [x.side, x.px, x.qty, x.link]), [['SELL', 101, 0.185, t.link + 'p1']]);
    assert.match(w.db.status, /«Усереднення» — вхід LONG на 18.53 USDT \(усього до 169 USDT з докупівлями, найбільший збиток до 10 USDT\)/);
    // наступний запуск нічого не повторює
    await runAll(w.deps);
    assert.equal(w.calls.limits.length, 5); assert.equal(w.calls.stops.length, 1); assert.equal(w.calls.orders.length, 1);
});

test('після докупівлі тейк переставляється на всю позицію від нової середньої (нове покоління ідентифікатора)', async () => {
    const w = world({ sl: 12 });
    await runAll(w.deps);
    const t = w.db.trades[0];
    w.fillRung(t, 1);
    w.later(60e3);
    await runAll(w.deps);
    assert.deepEqual(w.calls.cancels, [t.link + 'p1']);
    const tp = w.calls.limits.filter(x => x.ro).at(-1);
    const avg = (0.185 * 100 + 0.188 * 98.5) / (0.185 + 0.188);
    assert.deepEqual([tp.link, tp.qty, tp.px], [t.link + 'p2', 0.373, r2(avg * 1.01)]);
    assert.equal(t.status, 'open');
});

test('тейк виконано: спершу знімаються всі ордери угоди, потім угода закрита з результатом біржі; далі пауза профілю', async () => {
    const w = world({ sl: 12 });
    await runAll(w.deps);
    const t = w.db.trades[0];
    w.fillTp(t);
    w.later(60e3);
    await runAll(w.deps);
    assert.equal(t.status, 'closed', w.db.status); assert.equal(t.reason, 'tp'); assert.equal(t.pnl, 1.4);
    for (const k of [1, 2, 3]) assert.ok(w.calls.cancels.includes(t.link + 'd' + k), 'знято d' + k);
    assert.equal(w.calls.closes.length, 0);
    await runAll(w.deps);
    assert.equal(w.calls.orders.length, 1, 'пауза після угоди: нового входу одразу немає');
    w.later(61 * 60e3);
    await runAll(w.deps);
    assert.equal(w.calls.orders.length, 2, w.db.status);
});

test('страхувальний ордер не знявся: угода лишається відкритою, доки його не знято (без «осиротілих» ордерів)', async () => {
    const w = world({ sl: 12 });
    await runAll(w.deps);
    const t = w.db.trades[0];
    w.fillTp(t);
    w.fail.cancel.add(t.link + 'd3');
    await runAll(w.deps);
    assert.equal(t.status, 'open', 'не закрито, поки d3 висить');
    assert.match(w.db.status, /не всі ордери знято/);
    assert.equal(w.calls.orders.length, 1, 'нової угоди немає');
    w.fail.cancel.clear();
    await runAll(w.deps);
    assert.equal(t.status, 'closed'); assert.equal(t.reason, 'tp');
});

test('тейк і докупівля в ту саму хвилину: угода завершується за тейком, ордери знято, залишок позиції закрито', async () => {
    const w = world({ sl: 12 });
    await runAll(w.deps);
    const t = w.db.trades[0];
    w.fillTp(t);
    w.setPos(() => [{ symbol: 'ZZZUSDT', amt: 0.228, entry: 98, sl: 0 }]);   // після тейка виконався d1
    await runAll(w.deps);
    assert.equal(t.status, 'closed', w.db.status); assert.equal(t.reason, 'tp');
    assert.deepEqual(w.calls.closes.map(x => x.link), [t.link + 'x']);
    const iClose = w.calls.cancels.length;
    assert.ok(iClose >= 3, 'спершу зняття ордерів');
});

test('відповідь на страхувальний ордер загубилась, а угода скінчилась — цей ордер теж знімається', async () => {
    const w = world({ sl: 12 });
    const lim = w.ex.limit;
    w.ex.limit = async (s, side, qty, px, link, ro) => {
        const r = await lim(s, side, qty, px, link, ro);
        if (/d2$/.test(link)) throw new Error('network');          // ордер на біржі, відповіді немає
        return r;
    };
    await runAll(w.deps);
    const t = w.db.trades[0];
    assert.equal(t.plan.rungs.find(r => r.k === 2).on, false);
    w.setPos(() => []);
    await runAll(w.deps);
    assert.equal(t.status, 'closed', w.db.status);
    assert.ok(w.calls.cancels.includes(t.link + 'd2'), 'd2 знято');
});

test('стоп не поставився — ордери знято, позицію закрито', async () => {
    const w = world({ sl: 12 });
    w.fail.stop = true;
    await runAll(w.deps);
    const t = w.db.trades[0];
    assert.equal(t.status, 'closed', w.db.status); assert.equal(t.reason, 'sl_fail');
    assert.equal(w.calls.closes.length, 1);
    assert.equal(w.calls.limits.length, 0, 'без стопа драбину не ставимо');
});

test('збій мережі на тейку: наступний запуск повторює той самий ідентифікатор', async () => {
    const w = world({ sl: 12 });
    w.fail.limit = 'cb' + 'ab'.repeat(10) + 'p1';
    await runAll(w.deps);
    const t = w.db.trades[0];
    assert.equal(t.plan.tpWait, true);
    await runAll(w.deps);
    const tps = w.calls.limits.filter(x => x.ro).map(x => x.link);
    assert.deepEqual(tps, [t.link + 'p1', t.link + 'p1']);
    assert.equal(t.plan.tpWait, false);
});

test('стоп біржі зник (позицію відкрито заново) — ставиться знову; надто довга угода закривається', async () => {
    const w = world({ maxHoldH: 2, sl: 12 });
    await runAll(w.deps);
    const t = w.db.trades[0];
    w.setPos(ps => ps.map(x => ({ ...x, sl: 0 })));
    await runAll(w.deps);
    assert.equal(w.calls.stops.length, 2);
    w.later(2 * 3600e3 + 60e3);
    await runAll(w.deps);
    assert.equal(t.status, 'closed'); assert.equal(t.reason, 'hold'); assert.equal(w.calls.closes.length, 1);
});

test('кілька угод DCA на різних монетах (у межах «Угод одночасно»), один вхід за запуск; профіль із замалим першим ордером не входить і пояснює чому', async () => {
    const w = world({ symbols: ['ZZZUSDT', 'QQQUSDT', 'WWWUSDT'], sl: 12 });
    await runAll(w.deps);
    assert.equal(w.calls.orders.length, 1, 'один вхід за запуск');
    await runAll(w.deps); await runAll(w.deps);
    assert.deepEqual(w.calls.orders.map(o => o.symbol), ['ZZZUSDT', 'QQQUSDT'], 'друга угода — на іншій монеті; третьої немає: «Угод одночасно» = 2');
    assert.ok(w.db.trades.filter(t => t.strategy === 'dca').every(t => t.plan.budget > 0), 'бюджет угоди записано в план');
    // пара з великим мінімальним лотом пропускається, вхід — на наступній
    const w3 = world({ symbols: ['BIGUSDT', 'ZZZUSDT'], sl: 12 });
    const filt = w3.ex.filt;
    w3.ex.filt = async s => (s === 'BIGUSDT' ? { step: 1, minQty: 10, minN: 5, tick: 0.01 } : filt(s));
    await runAll(w3.deps);
    assert.deepEqual(w3.calls.orders.map(o => o.symbol), ['ZZZUSDT'], w3.db.status);
    // поруч з іншою стратегією при «Угод одночасно» = 1 DCA не займає єдине місце
    const w4 = world({ maxOpen: 1 });
    w4.deps.listUsers = async () => [{ user_id: 'u1', settings: { enabled: true, exchange: 'bybit', symbols: ['ZZZUSDT'], deposit: 1000, riskPct: 1, lev: 3, maxOpen: 1, strat: { dca: { p: 'calm', live: true }, lvlBreak: { p: 'agro', live: true } } } }];
    await runAll(w4.deps);
    assert.equal(w4.calls.orders.length, 0);
    assert.match(w4.db.status, /«Усереднення» чекає/);
    const w5 = world({ symbols: ['BIGUSDT'], sl: 12 });
    w5.ex.filt = w3.ex.filt;
    await runAll(w5.deps);
    assert.equal(w5.calls.orders.length, 0);
    assert.match(w5.db.status, /BIGUSDT: для мінімуму біржі вся угода вийшла б 9\d{3} USDT — більше за стелю 1000 USDT/);
});

test('замалий за ризиком перший ордер піднімається до мінімуму біржі; уся угода — не більше 1000 $ і не більше депозиту', async () => {
    // «Помірний»: за ризиком 1 % перший ордер 4.26 $ < мінімуму 5.1 $ → 5.1 $, уся угода 5.1 × 21.78 ≈ 111 $
    const w = world({ p: 'mid', sl: 20 });
    await runAll(w.deps);
    assert.deepEqual(w.calls.orders.map(o => o.notional), [5.1], w.db.status);
    const pr = withSl(20).profile('dca', 'mid'), z = SC.dcaSize(pr, 1000, 1, Infinity), budget = 5.1 * z.sumV;
    assert.match(w.db.status, new RegExp(`вхід LONG на 5.1 USDT \\(усього до ${Math.floor(budget)} USDT з докупівлями, найбільший збиток до ${Math.ceil(budget * z.lossFrac)} USDT — більше за ризик бота\\)`));
    // «Агресивний»: 5.1 × 50.26 ≈ 256 $ — входить при депозиті 1000, не входить при депозиті 200
    const wa = world({ p: 'agro', sl: 25 });
    await runAll(wa.deps);
    assert.deepEqual(wa.calls.orders.map(o => o.notional), [5.1], wa.db.status);
    const wb = world({ p: 'agro', sl: 25 });
    const lu = wb.deps.listUsers;
    wb.deps.listUsers = async () => (await lu()).map(u => ({ ...u, settings: { ...u.settings, deposit: 200 } }));
    await runAll(wb.deps);
    assert.equal(wb.calls.orders.length, 0);
    assert.match(wb.db.status, /«Усереднення» не входить — ZZZUSDT: для мінімуму біржі вся угода вийшла б 25\d USDT — більше за стелю 200 USDT/);
});

test('стеля DCA окрема: «Злам структури» й каталог лишаються до 100 $', () => {
    assert.equal(SC.DCA_MAX_USD, 1000);
    const src = fs.readFileSync(path.join(ROOT, 'supabase/functions/bot/bos-live.mjs'), 'utf8');
    assert.match(src, /export const BOS_MAX_USD = 100;/);
});

test('функція bot: dca-live.mjs у переліку файлів, відкриті угоди читаються незалежно від віку, міграція дозволяє dca', () => {
    const ts = fs.readFileSync(path.join(ROOT, 'supabase/functions/bot/index.ts'), 'utf8');
    assert.match(ts, /\(22\):.*\n.*dca-live\.mjs/);
    assert.match(ts, /\.in\("status", \["opening", "open"\]\)/);
    const sql = fs.readFileSync(path.join(ROOT, 'supabase/migrations/20261220090000_bot_dca.sql'), 'utf8');
    for (const id of ['bos', 'dca', ...SC.LIVE_IDS]) assert.ok(sql.includes(`'${id}'`), id);
});

test('свої монети усереднення: входить на першій вільній з вибраних, а не з пар бота', async () => {
    const w = world({ symbols: ['ZZZUSDT', 'QQQUSDT'], sl: 12 });
    w.deps.listUsers = async () => [{ user_id: 'u1', settings: { enabled: true, exchange: 'bybit', symbols: ['ZZZUSDT'], deposit: 1000, riskPct: 1, lev: 3, maxOpen: 2,
        strat: { dca: { p: 'calm', live: true, syms: ['QQQUSDT'] } } } }];
    await runAll(w.deps);
    assert.equal(w.calls.orders.length, 1, w.db.status);
    assert.equal(w.calls.orders[0].symbol, 'QQQUSDT');
});

test('без стопу (профілі за замовчуванням): стопа на біржі немає, ставляться всі докупівлі, угоду закриває тейк або «Макс. час угоди»', async () => {
    const w = world({ maxHoldH: 2 });
    await runAll(w.deps);
    assert.equal(w.calls.orders.length, 1, w.db.status);
    const t = w.db.trades[0], pr = SC.profile('dca', 'calm');
    assert.equal(t.sl, null); assert.equal(t.plan.slPct, 0); assert.equal(t.plan.sl, 0);
    assert.equal(w.calls.stops.length, 0, 'стоп не ставиться');
    assert.equal(w.calls.limits.filter(x => !x.ro).length, pr.so, 'усі докупівлі');
    await runAll(w.deps);
    assert.equal(w.calls.stops.length, 0, 'і наступного запуску теж');
    w.later(2 * 3600e3 + 60e3);
    await runAll(w.deps);
    assert.equal(t.status, 'closed'); assert.equal(t.reason, 'hold');
});

test('стеля DCA спільна: усі угоди «Усереднення» разом — не більше 1000 $ і не більше депозиту', async () => {
    // «Агресивний» без стопу: одна угода ≈ 583 $ (5,1 $ × 114,3); друга вже не вміщається в 1000 $
    const w = world({ p: 'agro', symbols: ['ZZZUSDT', 'QQQUSDT'], maxOpen: 3 });
    await runAll(w.deps); await runAll(w.deps);
    assert.deepEqual(w.calls.orders.map(o => o.symbol), ['ZZZUSDT'], w.db.status);
    assert.match(w.db.status, /QQQUSDT: усі угоди «Усереднення» разом вийшли б \d+ USDT — більше за стелю 1000 USDT \(уже зайнято 58\d USDT\)/);
    // «Спокійний» без стопу (≈ 72 $ за угоду) — обидві вміщаються
    const c = world({ p: 'calm', symbols: ['ZZZUSDT', 'QQQUSDT'], maxOpen: 3 });
    await runAll(c.deps); await runAll(c.deps);
    assert.deepEqual(c.calls.orders.map(o => o.symbol), ['ZZZUSDT', 'QQQUSDT']);
    // стара угода без budget у плані рахується з first і кроків
    const pr = SC.profile('dca', 'agro'), z = SC.dcaSize(pr, 1, 1, Infinity);
    assert.equal(Math.round(DL.dcaBudgetOf(SC, { first: 5.1, steps: z.rungs })), Math.round(5.1 * z.sumV));
    assert.equal(DL.dcaBudgetOf(SC, { first: 5.1, steps: z.rungs, budget: 77 }), 77);
});

test('«Де шукати» для усереднення: фільтр тікера й розклад діють; без свічок фільтр за свічками не пускає', async () => {
    const n = async scan => { const w = world({ scan }); await runAll(w.deps); return { n: w.calls.orders.length, note: w.db.status }; };
    assert.equal((await n({ flt: [{ m: 'vol24', from: 1e8 }] })).n, 1);
    assert.equal((await n({ flt: [{ m: 'vol24', from: 1e9 }] })).n, 0);
    const natr = await n({ flt: [{ m: 'natr', from: 0, to: 100 }] });   // біржа не віддала свічок
    assert.equal(natr.n, 0); assert.match(natr.note, /немає даних|свічки не отримано/);
    const day = new Date(T0).getUTCDay();
    assert.equal((await n({ days: day % 6 ? 'we' : 'wd' })).n, 0);
    assert.equal((await n({ days: day % 6 ? 'wd' : 'we' })).n, 1);
});

test('профіль «Свій» усереднення: тейк, стоп і кількість докупівель — числа власника', async () => {
    const w = world({ own: { tp: 2.5, so: 2, sl: 9 } });
    await runAll(w.deps);
    const p = w.db.trades[0].plan;
    assert.equal(p.prof, 'own'); assert.equal(p.tpPct, 2.5); assert.equal(p.slPct, 9);
    assert.equal(SC.dcaSize(SC.profile('dca', { p: 'calm', own: { so: 2 } }), 1, 1, Infinity).rungs.length, 2);
});
