// Тести стратегії «Злам структури» на серверному боті (bos-live.mjs, bos-runner.mjs) з підробленими біржею й базою:
// node --test tests/
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import { runAll } from '../supabase/functions/bot/runner.mjs';
import { BOS_MAX_USD, liveIssues, pickUniverse, toColumns, tradeCtx, seriesPausedUntil, entryFor, takeLegs, manage }
    from '../supabase/functions/bot/bos-live.mjs';
import { packOpt, unpackOpt } from '../supabase/functions/bot/bos-runner.mjs';
const require = createRequire(import.meta.url);
const A = require('../js/trade/assist-core.js');
const Metrics = require('../js/shell/metrics.js');
const B = require('../js/trade/bos-core.js');
const BC0 = require('../js/trade/bos-config.js');
const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');

// Синтетичні ряди коротші за справжні: рівні з вікна 10 свічок (рушій наживо бере те саме вікно, що й toEngine + pivot)
const BC = { ...BC0, toEngine: raw => { const e = BC0.toEngine(raw); e.opt.pivot = 10; return e; } };
const CFG = { ...BC0.BASE, side: 'long', live: true };
const ENG = BC.toEngine(CFG);

// Низхідна структура з рівнями 103,5 / 102,5 / 101,5, боковик біля 100 і ріст: Long на свічці 401 (як у bos-core.test.js)
const ramp = (a, b, n) => Array.from({ length: n }, (_, k) => a + (b - a) * (k + 1) / n);
const CLOSES = [...ramp(98, 98, 20), ...ramp(98, 103, 20), ...ramp(103, 99, 40), ...ramp(99, 102, 40), ...ramp(102, 99, 40),
    ...ramp(99, 101, 40), ...ramp(101, 100, 40), ...ramp(100, 100, 160), ...ramp(100, 106, 10), ...ramp(106, 106, 60)];
const SIG = 401;
const M0 = 29500000;                                   // хвилина першої свічки (кратна 5 — межі 5-хв свічок як на історії)
const nowAt = k => (M0 + k + 1) * 60e3 + 30e3;          // свічка k щойно закрилась, k + 1 формується
// Свічки Bybit (новіші першими) від 0 до last включно і ще одна, що формується
function bybitList(last, closes = CLOSES) {
    const out = [];
    for (let i = 0; i <= last + 1 && i < closes.length; i++) {
        const x = closes[i], o = i ? (closes[i - 1] + x) / 2 : x;
        out.push([String((M0 + i) * 60e3), String(o), String(Math.max(o, x) + 0.5), String(Math.min(o, x) - 0.5), String(x), '1', '1000000']);
    }
    return out.reverse();
}
const cols = (last, closes) => toColumns(bybitList(last, closes), nowAt(last));

test('toColumns: свічка, що формується, відкидається; дублі сторінок і порядок; t у хвилинах, v — обіг', () => {
    const list = bybitList(10);
    const c = toColumns([...list, ...list.slice(0, 3)], nowAt(10));
    assert.equal(c.t.length, 11);
    assert.equal(c.t[0], M0); assert.equal(c.t[10], M0 + 10);
    assert.equal(c.v[0], 1e6);
    assert.equal(toColumns(list, nowAt(10) - 31e3).t.length, 10);   // свічка 10 ще не закрилась
});

test('liveSignal на останній закритій свічці = вхід runSymbol на повній історії; на свічку раніше — сигналу немає', () => {
    const full = B.runSymbol(cols(CLOSES.length - 2), ENG.opt);
    assert.equal(full.length, 1); assert.equal(full[0].t, M0 + SIG);
    const p = B.liveSignal(cols(SIG), ENG.opt, { vol24: 9e8 });
    assert.ok(p);
    assert.equal(p.entry, full[0].entry); assert.equal(p.stop, full[0].stop); assert.equal(p.target, full[0].target);
    assert.equal(B.liveSignal(cols(SIG - 1), ENG.opt, { vol24: 9e8 }), null);
    assert.equal(B.liveSignal(cols(SIG), ENG.opt, { vol24: 1e6 }), null);                 // обіг нижче фільтра
    // відкрита угода на монеті або пауза після неї — без сигналу
    assert.equal(B.liveSignal(cols(SIG), ENG.opt, { vol24: 9e8, trades: [{ t: M0 + 300, p: 99, tx: null }] }), null);
    assert.equal(B.liveSignal(cols(SIG), ENG.opt, { vol24: 9e8, trades: [{ t: M0 + 300, p: 99, tx: M0 + 380, ret: 1 }] }), null);
    assert.ok(B.liveSignal(cols(SIG), ENG.opt, { vol24: 9e8, trades: [{ t: M0 + 200, p: 99, tx: M0 + 300, ret: 1 }] }));
});

test('entryFor: пропуск, якщо ціна вже за стопом чи першим тейком', () => {
    const c = cols(SIG);
    const ok = entryFor(B, c, ENG, { vol24: 9e8 }, 101.3);
    assert.ok(ok.plan); assert.equal(ok.plan.t, M0 + SIG); assert.equal(ok.plan.sig, M0 + SIG); assert.equal(ok.plan.dir, 1);
    assert.match(entryFor(B, c, ENG, { vol24: 9e8 }, 99).skip, /стопом/);
    assert.match(entryFor(B, c, ENG, { vol24: 9e8 }, ok.plan.takes[0] + 0.01).skip, /першим тейком/);
    assert.equal(entryFor(B, cols(SIG - 1), ENG, { vol24: 9e8 }, 101.3), null);
});

test('liveIssues: лише Bybit, сума в $, вхід на підході чи пробої, без фільтра обсягу, рівні до 15 хв', () => {
    assert.deepEqual(liveIssues(ENG, 'bybit'), []);
    const bad = (cfg, ex = 'bybit') => liveIssues(BC.toEngine({ ...CFG, ...cfg }), ex);
    assert.match(bad({}, 'binance')[0], /Bybit/);
    assert.match(bad({ size: 'pct' })[0], /\$/);
    assert.match(bad({ how: 'retest' })[0], /ретесті/);
    assert.match(bad({ how: 'reaction' })[0], /ретесті й реакції/);
    assert.match(bad({ vol: true })[0], /обсягу/);
    assert.match(bad({ tfs: [1, 60] })[0], /1 год/);
    assert.deepEqual(bad({ tfs: [1, 5, 15] }), []);
});

test('pickUniverse: одна монета; або ринок за обігом без чорного списку й TradFi, найбільший діапазон першим, до 10', () => {
    const tk = (s, vol, lo, hi) => ({ symbol: s, turnover24h: String(vol), lowPrice24h: String(lo), highPrice24h: String(hi) });
    const list = [tk('AAAUSDT', 1e8, 1, 1.5), tk('BBBUSDT', 1e8, 1, 1.2), tk('LOWUSDT', 1e6, 1, 3), tk('NVDAUSDT', 1e9, 1, 2),
        tk('BLKUSDT', 1e8, 1, 2), tk('ETH-PERP', 1e9, 1, 2), ...Array.from({ length: 12 }, (_, i) => tk(`X${i}USDT`, 1e8, 1, 1.01 + i / 1000))];
    const eng = BC.toEngine({ ...CFG, bl: ['BLKUSDT'] });
    const u = pickUniverse(list, eng, BC.TRADFI);
    assert.equal(u.length, 10);
    assert.deepEqual(u.slice(0, 2), ['AAAUSDT', 'BBBUSDT']);
    for (const s of ['LOWUSDT', 'NVDAUSDT', 'BLKUSDT', 'ETH-PERP']) assert.ok(!u.includes(s), s);
    assert.deepEqual(pickUniverse(list, BC.toEngine({ ...CFG, mode: 'one', coin: 'SOL' }), BC.TRADFI), ['SOLUSDT']);
});

test('takeLegs: накопичувальне округлення за кроком, малі частини переходять у наступну, разом не більше позиції', () => {
    const plan = { takes: [1, 2, 3, 4, 5, 6] };
    const sh = Array(6).fill(0.8 / 6);
    const a = takeLegs(10, plan, sh, { step: 1, minQty: 1, tick: 0.01 });
    assert.deepEqual(a.map(x => x.qty), [1, 1, 2, 1, 1, 2]);                // 1,33 → 1; 2,67 → 2; 4 → 4; …; 8
    assert.equal(a.reduce((s, x) => s + x.qty, 0), 8);
    const b = takeLegs(3, plan, sh, { step: 1, minQty: 1, tick: 0.01 });
    assert.deepEqual(b.map(x => [x.k, x.qty]), [[2, 1], [4, 1]]);
    assert.deepEqual(takeLegs(0.5, plan, sh, { step: 1, minQty: 1, tick: 0.01 }), []);
    const c = takeLegs(0.3, { takes: [100.123456] }, [1], { step: 0.1, minQty: 0.1, tick: 0.01 });
    assert.deepEqual(c, [{ k: 0, qty: 0.3, px: 100.12 }]);
});

test('seriesPausedUntil: N збиткових угод за вікно → пауза від останньої', () => {
    const pf = { lossN: 3, lossWin: 1440, lossPause: 60 };
    const x = (tx, ret) => ({ t: tx - 10, tx, ret });
    assert.equal(seriesPausedUntil([x(100, -1), x(200, -1), x(300, -1)], pf), 360);
    assert.equal(seriesPausedUntil([x(100, -1), x(200, 1), x(300, -1)], pf), -Infinity);
    assert.equal(seriesPausedUntil([x(100, -1), x(2000, -1), x(2100, -1)], pf), -Infinity);
    assert.equal(seriesPausedUntil([x(100, -1), x(200, -1), { t: 1, tx: null, ret: 0 }], pf), -Infinity);
});

test('manage: кожна закрита свічка обробляється один раз; повтор з тими самими свічками нічого не змінює; стоп моделі', () => {
    const c = cols(SIG);
    const plan = { ...entryFor(B, c, ENG, { vol24: 9e8 }, 101.3).plan, opt: packOpt(ENG.opt) };
    const eng = { opt: unpackOpt(plan.opt) };
    const r1 = manage(B, c, plan, eng, M0 + SIG + 1);
    assert.equal(r1.done, false); assert.equal(r1.plan.last, M0 + SIG);
    const r2 = manage(B, c, r1.plan, eng, M0 + SIG + 1);
    assert.deepEqual(r2.plan, r1.plan);
    // далі ріст до 106: тейки моделі, беззбиток і трейлінг підтягують стоп
    const r3 = manage(B, cols(SIG + 40), r1.plan, eng, M0 + SIG + 41);
    assert.ok(r3.plan.ts.fills >= 2 && r3.plan.ts.stop > plan.stop);
    // повтор з тими самими свічками: старі свічки (нижче вже підтягнутого стопа) не обробляються вдруге
    const r3b = manage(B, cols(SIG + 40), r3.plan, eng, M0 + SIG + 41);
    assert.equal(r3b.done, false); assert.deepEqual(r3b.plan, r3.plan);
    // обвал під стоп — угоду закрито моделлю
    const crash = CLOSES.slice(0, SIG + 1).concat(ramp(101, 95, 5));
    const r4 = manage(B, cols(SIG + 5, crash), r1.plan, eng, M0 + SIG + 6);
    assert.equal(r4.done, true); assert.ok(['stop', 'fake'].includes(r4.reason), r4.reason);   // аварійний вихід або стоп
    // надто довга угода — закрити, щоб свічка входу не випала з вікна
    assert.equal(manage(B, c, plan, eng, M0 + SIG + 5000).reason, 'hold');
    assert.deepEqual(unpackOpt(packOpt({ timerMin: Infinity, fakeMin: -1, beMove: Infinity })), { timerMin: Infinity, fakeMin: -1, beMove: Infinity });
});

test('tradeCtx: угоди бота → стан монети (відкрита — без виходу), невдалі входи не рахуються', () => {
    const rows = [{ status: 'closed', plan: { t: 10, entry: 5 }, closed_at: new Date(20 * 60e3).toISOString(), pnl: -2, notional: 100 },
        { status: 'open', plan: { t: 30, entry: 6 } }, { status: 'failed', plan: { t: 40, entry: 7 } }];
    assert.deepEqual(tradeCtx(rows), [{ t: 10, p: 5, tx: 20, ret: -2 }, { t: 30, p: 6, tx: null, ret: 0 }]);
});

test('bos-config: торгівля наживо лише при live === true', () => {
    assert.equal(BC0.normalize({ ...BC0.BASE, live: true }).live, true);
    for (const v of ['true', 1, {}, null, undefined]) assert.equal(BC0.normalize({ ...BC0.BASE, live: v }).live, false);
    assert.equal(BC0.toEngine(BC0.BASE).live, false);
});

// ---------- повний запуск бота з підробленими біржею й базою ----------
function world({ live = true, enabled = true, exchange = 'bybit', at = SIG, closes = CLOSES, trades = [], positions = [], stopErr = null, cfg = {} } = {}) {
    const db = { trades: trades.map((t, i) => ({ id: i + 1, ...t })), status: null, nextId: 100 };
    const calls = { orders: [], closes: [], stops: [], limits: [], cancels: [] };
    let pos = positions.slice();
    const ex = {
        positions: async () => pos,
        byLink: async () => null,
        filt: async () => ({ step: 0.1, minQty: 0.1, minN: 5, tick: 0.01 }),
        tradingStop: async (s, o) => { if (stopErr) throw stopErr; calls.stops.push({ s, ...o }); },
        limit: async (s, side, qty, px, link, ro) => { calls.limits.push({ s, side, qty, px, link, ro }); return { link }; },
        cancel: async (s, link) => { calls.cancels.push(link); },
        closedPnl: async () => [{ t: Date.now() + 1e9, pnl: -1.25, px: 99 }],
    };
    const deps = {
        A, Metrics, B, BC, now: () => nowAt(at), rand: n => new Uint8Array(n).fill(171),
        fetchJson: async url => {
            if (url.includes('/kline')) {
                if (url.includes('end=')) return { retCode: 0, result: { list: [] } };
                return { retCode: 0, result: { list: url.includes('ZZZUSDT') ? bybitList(at, closes) : [] } };
            }
            return { retCode: 0, result: { list: [{ symbol: 'ZZZUSDT', lastPrice: '101.3', turnover24h: '9e8', lowPrice24h: '98', highPrice24h: '106', price24hPcnt: '0.01' }] } };
        },
        listUsers: async () => [{ user_id: 'u1', settings: { enabled, exchange, symbols: ['ETHUSDT'], deposit: 1000, riskPct: 1, lev: 3, bos: { ...CFG, live, ...cfg } } }],
        openTrades: async () => db.trades.filter(t => t.status === 'opening' || t.status === 'open').map(t => ({ ...t })),
        bosTrades: async () => db.trades.filter(t => t.strategy === 'bos').map(t => ({ ...t })),
        closedToday: async () => [], lastOpenAt: async () => null,
        secretsFor: async () => ({ key: 'k', secret: 's', status: 'active' }),
        makeExchange: () => ex,
        marketNotional: async (e, symbol, side, notional, lev, link) => { calls.orders.push({ symbol, side, notional, lev, link }); pos = [...pos, { symbol, amt: 0.9 }]; return { qty: 0.9, price: 101.4, status: 'Filled', link }; },
        closePosition: async (e, symbol, link) => { calls.closes.push({ symbol, link }); pos = pos.filter(p => p.symbol !== symbol); return { price: 99 }; },
        insertTrade: async row => { const id = db.nextId++; db.trades.push({ id, ...row, created_at: new Date(nowAt(at)).toISOString() }); return id; },
        updateTrade: async (id, patch) => { Object.assign(db.trades.find(t => t.id === id), patch); },
        setStatus: async (uid, note) => { db.status = note; },
        lockUser: async () => true, unlockUser: async () => {},
    };
    return { db, calls, deps, setAt: k => { at = k; } };
}

test('вхід: запис «opening» до ордера, сума не більше стелі, стоп моделі на біржі, тейки reduceOnly з ідентифікаторами угоди', async () => {
    const w = world();
    await runAll(w.deps);
    assert.equal(w.calls.orders.length, 1, w.db.status);
    const o = w.calls.orders[0];
    assert.equal(o.symbol, 'ZZZUSDT'); assert.equal(o.side, 'BUY'); assert.equal(o.notional, BOS_MAX_USD);   // у налаштуваннях 200 $
    assert.match(o.link, /^cb[0-9a-f]{20}$/);
    const t = w.db.trades.find(x => x.link === o.link);
    assert.equal(t.strategy, 'bos'); assert.equal(t.status, 'open'); assert.equal(t.plan.sig, M0 + SIG);
    assert.equal(w.calls.stops.length, 1); assert.equal(w.calls.stops[0].tp, 0);
    assert.equal(w.calls.stops[0].sl, Math.round(t.plan.stop * 100) / 100);
    assert.ok(w.calls.limits.length >= 1 && w.calls.limits.every(l => l.ro === true && l.side === 'SELL' && l.link.startsWith(o.link + 't')));
    assert.ok(w.calls.limits.reduce((a, l) => a + l.qty, 0) <= 0.9 * 0.8 + 1e-9);
    assert.equal(t.plan.placed, true);
    assert.match(w.db.status, /Злам структури» — вхід LONG/);
});

test('без live, з вимкненим ботом, на Binance чи з непідтримуваним налаштуванням — входу немає, причина в журналі', async () => {
    for (const [o, re] of [[{ live: false }, /Сигналу немає|Бот/], [{ enabled: false }, /вимкнено/], [{ exchange: 'binance' }, /Bybit/],
        [{ cfg: { how: 'retest' } }, /ретесті/]]) {
        const w = world(o);
        await runAll(w.deps);
        assert.equal(w.calls.orders.filter(x => x.symbol === 'ZZZUSDT').length, 0, JSON.stringify(o));
        assert.match(w.db.status || '', re, JSON.stringify(o));
    }
});

test('одна спроба на монету й свічку: невдалий вхід на тій самій свічці не повторюється', async () => {
    const w = world();
    w.deps.marketNotional = async (e, symbol, side, notional, lev, link) => { w.calls.orders.push({ link }); const er = new Error('rejected'); er.expose = true; throw er; };
    await runAll(w.deps);
    assert.equal(w.calls.orders.length, 1);
    assert.equal(w.db.trades[0].status, 'failed');
    await runAll(w.deps);
    assert.equal(w.calls.orders.length, 1);
});

test('відкрита угода стратегії: помічник її не закриває за своїми правилами, модель веде стоп, повтор нічого не дублює', async () => {
    const w = world();
    await runAll(w.deps);
    const t = w.db.trades[0];
    t.sl = 200;                                          // колонка sl помічника: «ціна нижче стопа» — помічник закрив би
    w.setAt(SIG + 40);
    await runAll(w.deps);
    assert.equal(w.calls.closes.length, 0, w.db.status);
    assert.equal(t.status, 'open');
    assert.ok(w.calls.stops.length >= 2 && w.calls.stops.at(-1).sl > w.calls.stops[0].sl);   // беззбиток/трейлінг
    const n = w.calls.stops.length, nl = w.calls.limits.length;
    await runAll(w.deps);
    assert.equal(w.calls.stops.length, n); assert.equal(w.calls.limits.length, nl);
    assert.equal(w.calls.orders.length, 1);
});

test('позиції на біржі вже немає → угоду закрито, тейки знято, результат з closed-pnl біржі', async () => {
    const w = world();
    await runAll(w.deps);
    const t = w.db.trades[0];
    const ex = w.deps.makeExchange(); ex.positions = async () => [];
    await runAll(w.deps);
    assert.equal(t.status, 'closed'); assert.equal(t.reason, 'exchange'); assert.equal(t.pnl, -1.25);
    assert.deepEqual(w.calls.cancels.sort(), t.plan.legs.map(k => `${t.link}t${k}`).sort());
});

test('модель закрила угоду (обвал під стоп) → закриття ринком з ідентифікатором угоди', async () => {
    const crash = CLOSES.slice(0, SIG + 2).concat(ramp(101, 95, 5));
    const w = world({ closes: crash });
    await runAll(w.deps);
    const t = w.db.trades[0];
    w.setAt(SIG + 6);
    await runAll(w.deps);
    assert.equal(w.calls.closes.length, 1); assert.equal(w.calls.closes[0].link, t.link + 'x');
    assert.equal(t.status, 'closed'); assert.ok(['stop', 'be', 'fake'].includes(t.reason), t.reason);
});

test('стоп на біржі не ставиться → позицію одразу закрито (без стопа не тримаємо)', async () => {
    const er = new Error('bad sl'); er.expose = true;
    const w = world({ stopErr: er });
    await runAll(w.deps);
    const t = w.db.trades[0];
    assert.equal(w.calls.closes.length, 1);
    assert.equal(t.status, 'closed'); assert.equal(t.reason, 'sl_fail');
});

test('функція bot: міграція стратегії й нові файли в списку розгортання', () => {
    const sql = fs.readFileSync(path.join(ROOT, 'supabase/migrations/20261219120000_bot_bos.sql'), 'utf8');
    assert.match(sql, /add column strategy text check \(strategy is null or strategy = 'bos'\)/);
    assert.match(sql, /add column plan jsonb/);
    const ts = fs.readFileSync(path.join(ROOT, 'supabase/functions/bot/index.ts'), 'utf8');
    for (const f of ['bos-runner.mjs', 'bos-live.mjs', 'bos-core.js', 'bos-config.js']) assert.ok(ts.includes(f), f);
    assert.match(ts, /import "\.\/bos-core\.js"/); assert.match(ts, /import "\.\/bos-config\.js"/);
});
