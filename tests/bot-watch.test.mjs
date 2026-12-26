// «Сторожить / Сетапи / Пропуски»: облік сигналів серверного бота (watch.mjs, bos-runner.mjs) з підробленими біржею й базою.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import { runAll } from '../supabase/functions/bot/runner.mjs';
import { createWatch, ITEMS_MAX } from '../supabase/functions/bot/watch.mjs';
import { crowdReader, refreshFunds } from '../supabase/functions/bot/crowd.mjs';
import { bookWatch } from '../supabase/functions/bot/den-live.mjs';
const require = createRequire(import.meta.url);
const A = require('../js/trade/assist-core.js'), Metrics = require('../js/shell/metrics.js'), B = require('../js/trade/bos-core.js');
const BC = require('../js/trade/bos-config.js'), SC = require('../js/trade/strat-core.js'), X = require('../js/trade/scan-core.js'), D = require('../js/density/density.js'), C = require('../js/trade/crowd-core.js');

// Ті самі свічки, що в tests/bot-strat-live.test.mjs: пробій рівня 102 на свічці 401
const saw = (n, p, a) => Array.from({ length: n }, (_, i) => { const x = p + (i % 2 ? a : -a) * 0.3; return [x, x + a, x - a, x, 1000]; });
const ROWS = [...saw(200, 100, 0.2), [100, 102, 99.8, 100.2, 1000], ...saw(200, 100.5, 0.2), [100.6, 102.7, 100.5, 102.6, 5000]];
const SIG = 401, M0 = 29500000, NOW = (M0 + SIG + 1) * 60e3 + 30e3;
const LIST = ROWS.map((r, i) => [String((M0 + i) * 60e3), ...r.slice(0, 4).map(String), '1', String(r[4])]).reverse();

function world({ strat = { lvlBreak: { p: 'agro', live: true } }, symbols = ['ZZZUSDT'], trades = [], maxOpen = 1, last = '102.8', closed = [], enabled = true, more = {}, fail = {}, C = null, crowd = 0.6 } = {}) {
    const db = { trades: trades.map((t, i) => ({ id: i + 1, ...t })), setups: [], watch: null, status: '' }, orders = [], urls = [];
    let pos = db.trades.filter(t => t.status === 'open').map(t => ({ symbol: t.symbol, amt: 1 }));
    const ex = { positions: async () => pos, byLink: async () => null, filt: async () => ({ step: 0.01, minQty: 0.01, minN: 5, tick: 0.01 }), tradingStop: async () => {}, limit: async () => ({}), cancel: async () => {}, closedPnl: async () => [] };
    const deps = {
        A, Metrics, B, BC, SC, X, D, ...(C ? { C } : {}), now: () => NOW, rand: n => new Uint8Array(n).fill(171),
        fetchJson: async url => {
            if (url.includes('account-ratio') || url.includes('topLongShort')) {
                urls.push(url); if (crowd === null) throw new Error('403');
                const at = i => NOW - i * 300e3, l = Array.from({ length: 49 }, (_, i) => i);
                return url.includes('bybit') ? { retCode: 0, result: { list: l.map(i => ({ timestamp: at(i), buyRatio: crowd })) } } : l.map(i => ({ timestamp: at(i), longAccount: 0.4 }));
            }
            if (url.includes('/kline')) return { retCode: 0, result: { list: url.includes('end=') ? [] : LIST } };
            return { retCode: 0, result: { list: ['ZZZUSDT', 'YYYUSDT', 'QQQUSDT'].map(symbol => ({ symbol, lastPrice: last, turnover24h: '9e8', lowPrice24h: '99', highPrice24h: '103', price24hPcnt: '0.01' })) } };
        },
        listUsers: async () => [{ user_id: 'u1', settings: { enabled, exchange: 'bybit', symbols, deposit: 1000, riskPct: 1, lev: 3, maxOpen, dailyLossPct: 3, strat, ...more } }],
        openTrades: async () => db.trades.filter(t => ['opening', 'open'].includes(t.status)).map(t => ({ ...t })),
        stratTrades: async () => db.trades.map(t => ({ ...t })), recentTrades: async () => db.trades.map(t => ({ ...t })),
        closedToday: async () => closed, lastOpenAt: async () => null, secretsFor: async () => ({ key: 'k', secret: 's', status: 'active' }), makeExchange: () => ex,
        marketNotional: async (e, symbol) => { if (fail.order) throw fail.order; orders.push(symbol); pos = [...pos, { symbol, amt: 1 }]; return { qty: 1, price: 102.8 }; },
        closePosition: async () => ({ price: 1 }),
        insertTrade: async row => { const id = 100 + db.trades.length; db.trades.push({ id, ...row, created_at: new Date(NOW).toISOString() }); return id; },
        updateTrade: async (id, p) => { Object.assign(db.trades.find(t => t.id === id), p); },
        setStatus: async (u, n) => { db.status = n; }, addEvents: async () => {}, lockUser: async () => true, unlockUser: async () => {},
        saveSetups: async (u, list) => { if (fail.save) throw new Error('db'); db.setups.push(...list); },
        saveWatch: async (u, w) => { if (fail.save) throw new Error('db'); db.watch = JSON.parse(JSON.stringify(w)); },
    };
    return { db, orders, urls, run: () => runAll(deps) };
}
const OPEN = { strategy: 'lvlBreak', symbol: 'QQQUSDT', status: 'opening', created_at: new Date(NOW).toISOString(), plan: { sig: 1 } };

test('вхід записано як сетап «увійшов»; другий сигнал тієї ж хвилини — пропуск, ордер один', async () => {
    const w = world({ symbols: ['ZZZUSDT', 'YYYUSDT'], maxOpen: 3 });
    await w.run();
    assert.equal(w.orders.length, 1);
    assert.deepEqual(w.db.setups.map(x => [x.outcome, x.reason]).sort(), [['entered', null], ['skipped', 'one']]);
    const s = w.db.setups.find(x => x.outcome === 'entered');
    assert.equal(s.symbol, w.orders[0]); assert.equal(s.side, 'long'); assert.equal(s.sig, M0 + SIG); assert.equal(s.price, 102.8); assert.ok(Math.abs(s.level - 102) < 0.01);
});

test('місць немає: бот шукає далі, але не входить; причина — «slots», статус каже про ліміт', async () => {
    const w = world({ trades: [OPEN] });
    await w.run();
    assert.equal(w.orders.length, 0);
    assert.deepEqual(w.db.setups.map(x => [x.symbol, x.outcome, x.reason]), [['ZZZUSDT', 'skipped', 'slots']]);
    assert.match(w.db.status, /відкрито 1 з 1/); assert.doesNotMatch(w.db.status, /сигналу немає|пропущено/);
    assert.equal(w.db.watch.why.code, 'slots');
});

test('денний ліміт збитку: сигнал записано, входу немає', async () => {
    const w = world({ closed: [{ pnl: -31 }] });
    await w.run();
    assert.equal(w.orders.length, 0); assert.equal(w.db.setups[0].reason, 'loss');
});

test('зайнята монета, пауза після угоди, ціна втекла, відмова біржі — свої причини', async () => {
    const busy = world({ maxOpen: 3, trades: [{ ...OPEN, strategy: 'trBreak', symbol: 'ZZZUSDT' }] });
    await busy.run(); assert.equal(busy.orders.length, 0); assert.equal(busy.db.setups[0].reason, 'busy');
    const pause = world({ trades: [{ strategy: 'lvlBreak', symbol: 'ZZZUSDT', status: 'closed', pnl: 1, closed_at: new Date(NOW - 60e3).toISOString(), created_at: new Date(NOW - 9e5).toISOString(), plan: { sig: 1 } }] });
    await pause.run(); assert.equal(pause.orders.length, 0); assert.equal(pause.db.setups[0].reason, 'pause'); assert.equal(pause.db.watch.items[0].b, 'pause');
    const gone = world({ last: '90' });
    await gone.run(); assert.equal(gone.orders.length, 0); assert.equal(gone.db.setups[0].reason, 'price');
    const no = world({ fail: { order: Object.assign(new Error('rejected'), { expose: true }) } });
    await no.run(); assert.equal(no.db.setups[0].reason, 'exchange'); assert.equal(no.db.setups[0].outcome, 'skipped');
});

test('збій запису обліку не заважає угоді', async () => {
    const err = console.error; console.error = () => {};
    try { const w = world({ fail: { save: true } }); await w.run(); assert.equal(w.orders.length, 1); assert.equal(w.db.trades[0].status, 'open'); }
    finally { console.error = err; }
});

test('«Сторожить»: рядок на кожну стратегію й монету; вимкнений бот і усереднення — з поясненням', async () => {
    const w = world({ strat: { lvlBreak: { p: 'agro', live: true }, trBreak: { p: 'agro', live: true }, impFade: { p: 'agro', live: true }, dca: { live: true } } });
    await w.run();
    const by = Object.fromEntries(w.db.watch.items.map(x => [x.id, x]));
    assert.deepEqual(Object.keys(by).sort(), ['dca', 'impFade', 'lvlBreak', 'trBreak']);
    assert.equal(by.impFade.sym, 'ZZZUSDT'); assert.ok(by.impFade.k);
    assert.match(by.dca.t, /Щойно відкрито угоду/);
    const idle = world({ strat: { trBreak: { p: 'calm', live: true }, dca: { live: true } } });
    await idle.run(); assert.match(idle.db.watch.items.find(x => x.id === 'dca').t, /«Усереднення» чекає/);
    const off = world({ enabled: false });
    await off.run(); assert.equal(off.db.watch.why.code, 'off'); assert.equal(off.db.setups.length, 0);
});

test('чого чекає стратегія: рівень зверху — напрям відскоку й пробою протилежні; спокійна монета; імпульс', () => {
    const c = { t: [], o: [], h: [], l: [], c: [], v: [] };
    ROWS.slice(0, 400).forEach((r, i) => { c.t.push(i); c.o.push(r[0]); c.h.push(r[1]); c.l.push(r[2]); c.c.push(r[3]); c.v.push(r[4]); });
    const own = o => ({ p: 'agro', own: { minNatr: 0.05, touch: 1, ...o } });
    const a = SC.liveState('lvlBounce', c, own()), b = SC.liveState('lvlBreak', c, own());
    assert.equal(a.sig, null); assert.equal(a.watch.k, 'level'); assert.equal(a.watch.p, b.watch.p); assert.equal(a.watch.dir, -b.watch.dir);
    assert.ok(Math.abs(a.watch.d - Math.abs(a.watch.p / c.c[399] - 1) * 100) < 0.01);
    assert.equal(SC.liveState('lvlBreak', c, { p: 'agro', own: { minNatr: 3 } }).watch.k, 'calm');
    assert.equal(SC.liveState('impFade', c, { p: 'agro', own: { minNatr: 0.05 } }).watch.k, 'short', 'розмах рахується за добу');
    // доба спокійних свічок: «Затухання» чекає розмаху доби, «Продовження» — відходу від мінімуму, далі — руху у %
    const d = { t: [], o: [], h: [], l: [], c: [], v: [] };
    for (let i = 0; i < 1500; i++) { const x = 100 + 4 * Math.sin(i / 300); d.t.push(i); d.o.push(x); d.h.push(x + 0.3); d.l.push(x - 0.3); d.c.push(x); d.v.push(10); }
    const f = SC.liveState('impFade', d, { p: 'agro', own: { minNatr: 0.05 } }).watch; assert.equal(f.k, 'range'); assert.ok(f.now < f.need);
    const r = SC.liveState('impCont', d, { p: 'agro', own: { minNatr: 0.05 } }).watch; assert.equal(r.k, 'rise'); assert.ok(r.now < r.need);
    const m = SC.liveState('impFade', d, { p: 'agro', own: { minNatr: 0.05, range: 5 } }).watch; assert.equal(m.k, 'movePct'); assert.ok(m.now < m.need);
    assert.equal(SC.liveState('impCont', c, { p: 'agro', own: { minNatr: 0.05 } }).watch.k, 'short', 'доби свічок ще немає');
});

test('watch: межа рядків; пропуск плотності — раз на 15 хв; вхід плотності — своєю хвилиною', async () => {
    const got = {}, w = createWatch({ uid: 'u', nowMs: NOW, bookIds: ['denBreak'], deps: { saveSetups: async (u, l) => { got.l = l; }, saveWatch: async (u, x) => { got.w = x; } } });
    for (let i = 0; i < ITEMS_MAX + 9; i++) w.item('x', 'A', { k: 'nolevel' });
    for (const sig of [1500, 1501, 1514, 1515]) w.setup('denBreak', 'AUSDT', { dir: -1, sig, price: 1, level: 2 }, { code: 'slots', text: 'x'.repeat(300) });
    w.setup('denBreak', 'AUSDT', { dir: 1, sig: 1517, price: 1, level: 2 }, null);
    await w.flush();
    assert.equal(got.w.items.length, ITEMS_MAX); assert.deepEqual(got.l.map(x => x.sig), [1500, 1515, 1517]); assert.equal(got.l[0].note.length, 200); assert.equal(got.l[0].side, 'short');
});

test('найближча заявка: відскок — від неї, пробій — крізь неї; немає — nowall', () => {
    const lv = (p, s, big) => Array.from({ length: 60 }, (_, i) => [+(p + s * (i + 1) * 0.05).toFixed(2), i === big ? 5000 : 10]);
    const bk = D.parseBook({ bids: lv(100, -1, 7), asks: lv(100, 1, -1) }), pr = SC.profile('denBreak', 'mid');
    const a = bookWatch(D, bk, 100, pr, false), b = bookWatch(D, bk, 100, pr, true);
    assert.deepEqual([a.k, a.p, a.dir, b.dir], ['wall', 99.6, 1, -1]);
    assert.equal(bookWatch(D, D.parseBook({ bids: lv(100, -1, -1), asks: lv(100, 1, -1) }), 100, pr, true).k, 'nowall');
});

test('міграція й index.ts: RLS, лише читання для власника, запис і прибирання — сервером', () => {
    const sql = fs.readFileSync(new URL('../supabase/migrations/20261223060000_bot_setups.sql', import.meta.url), 'utf8');
    assert.match(sql, /enable row level security/); assert.match(sql, /for select to authenticated using \(user_id = \(select auth\.uid\(\)\)\)/);
    assert.match(sql, /revoke all on public\.bot_setups from public, anon, authenticated;\s*grant select on public\.bot_setups to authenticated;/);
    const ts = fs.readFileSync(new URL('../supabase/functions/bot/index.ts', import.meta.url), 'utf8');
    assert.match(ts, /saveSetups:[\s\S]*ignoreDuplicates: true[\s\S]*\.lt\("created_at", before\)/); assert.match(ts, /saveWatch:/);
});

// ---------- «Натовп і великі» (crowd-core.js, crowd.mjs) ----------
const flt = (m, from, to) => ({ lvlBreak: { p: 'agro', live: true, scan: { on: true, flt: [{ m, from, to }] } } });

test('до сигналу записано натовп і великих; без фільтра вхід від них не залежить', async () => {
    const w = world({ C });
    await w.run();
    assert.equal(w.orders.length, 1);
    const s = w.db.setups[0]; assert.deepEqual([s.outcome, s.crowd, s.crowd4, s.top, s.top4], ['entered', 60, 0, 40, 0]); assert.equal(w.urls.length, 2, 'по одному запиту на джерело');
    const bad = world({ C, crowd: null }); await bad.run();
    assert.equal(bad.orders.length, 1); assert.equal(bad.db.setups[0].crowd, null);
});
test('фільтр натовпу: забагато в бік угоди або немає даних — входу немає; у межах — вхід', async () => {
    const no = world({ C, strat: flt('crowd', null, 55) }); await no.run();
    assert.equal(no.orders.length, 0); assert.equal(no.db.setups[0].reason, 'filter'); assert.match(no.db.setups[0].note, /Натовп у бік угоди: 60/);
    const yes = world({ C, strat: flt('crowd', null, 65) }); await yes.run(); assert.equal(yes.orders.length, 1);
    for (const o of [{ C, crowd: null }, {}]) { const n = world({ ...o, strat: flt('crowd', null, 65) }); await n.run(); assert.equal(n.orders.length, 0); assert.match(n.db.setups[0].note, /немає даних/); }
});
test('усереднення теж слухає фільтр натовпу', async () => {
    const w = world({ C, strat: { dca: { live: true, scan: { on: true, flt: [{ m: 'crowd', from: null, to: 10 }] } } } });
    await w.run(); assert.equal(w.orders.length, 0); assert.match(w.db.status, /Натовп у бік угоди/);
});
test('повільна відповідь не тримає запуск; запит на монету один', async () => {
    let n = 0; const read = crowdReader({ C: { load: () => { n++; return new Promise(() => {}); } }, nowMs: NOW, limitMs: 20 });
    assert.deepEqual(await Promise.all([read('AUSDT'), read('AUSDT')]), [{ crowd: null, top: null }, { crowd: null, top: null }]); assert.equal(n, 1);
});
test('звіт CFTC: раз на 6 год; збій лишає старий звіт і повторює через 30 хв', async () => {
    const err = console.error; console.error = () => {};
    try {
        let db = null, n = 0, ok = true;
        const go = t => refreshFunds({ C: { ...C, parseFunds: x => x }, nowMs: t, loadFacts: async () => db, saveFacts: async (k, d) => { db = d; }, fetchJson: async () => { n++; if (!ok) throw new Error('500'); return [{ coin: 'BTC' }]; } });
        await go(0); await go(3600e3); assert.equal(n, 1); assert.equal(db.next, 6 * 3600e3);
        ok = false; await go(6 * 3600e3); assert.equal(n, 2); assert.deepEqual(db, { next: 6.5 * 3600e3, list: [{ coin: 'BTC' }] });
        await refreshFunds({ C, nowMs: 0, loadFacts: async () => { throw new Error('db'); } });
    } finally { console.error = err; }
});
test('міграція: market_facts лише читається після входу', () => {
    const sql = fs.readFileSync(new URL('../supabase/migrations/20261225010000_crowd.sql', import.meta.url), 'utf8');
    assert.match(sql, /market_facts enable row level security/); assert.match(sql, /revoke all on public\.market_facts from public, anon, authenticated;\s*grant select on public\.market_facts to authenticated;/);
});
