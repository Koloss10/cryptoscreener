// Плотності наживо (supabase/functions/bot/den-live.mjs): пошук заявки, відскок, «з'їдання» між запусками, зникла заявка.
// І вхід через серверний бот (bos-runner.mjs) з підробленими біржею, стаканом і базою. node --test tests/
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import * as DN from '../supabase/functions/bot/den-live.mjs';
import { runAll } from '../supabase/functions/bot/runner.mjs';
const require = createRequire(import.meta.url);
const D = require('../js/density/density.js');
const A = require('../js/trade/assist-core.js');
const Metrics = require('../js/shell/metrics.js');
const B = require('../js/trade/bos-core.js');
const BC = require('../js/trade/bos-config.js');
const SC = require('../js/trade/strat-core.js');
const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');

// Стакан навколо 100: рівні через 0.01, звичайні по 10 шт (1000 $); стіна — qty на ціні
function book({ bidWall = null, askWall = null, n = 150 } = {}) {
    const bids = [], asks = [];
    for (let i = 0; i < n; i++) {
        const b = +(99.99 - i * 0.01).toFixed(2), a = +(100.01 + i * 0.01).toFixed(2);
        bids.push([b, bidWall && bidWall[0] === b ? bidWall[1] : 10]);
        asks.push([a, askWall && askWall[0] === a ? askWall[1] : 10]);
    }
    return { bids, asks };
}
const MID = SC.profile('denBounce', 'mid'), BRK = SC.profile('denBreak', 'mid');

test('відскок: заявка-покупець ≥ ×wallX і ≥ 50 тис. $ нижче ціни в межах dist % → Long, стоп за заявкою, тейк rr стопів', () => {
    const bk = book({ bidWall: [99.5, 1000] });                  // 99,5 тис. $ — у 100 разів більша за сусідні
    const s = DN.bounceSig(D, bk, 100, MID);
    assert.equal(s.dir, 1); assert.equal(s.level, 99.5);
    assert.ok(Math.abs(s.stop - 99.5 * (1 - MID.sl / 100)) < 1e-9);
    assert.deepEqual(s.wall, { side: 'bid', price: 99.5, qty: 1000 });
    const pl = SC.plan(0, s, 100, 0.5, MID);
    assert.ok(Math.abs(pl.target - (100 + MID.rr * (100 - s.stop))) < 1e-9);
    // продавець над ціною → Short
    assert.equal(DN.bounceSig(D, book({ askWall: [100.3, 1000] }), 100, MID).dir, -1);
    // далі за dist, замала в $ або не така вже й велика — немає сигналу
    assert.equal(DN.bounceSig(D, book({ bidWall: [98.5, 1000] }), 100, MID), null);
    assert.equal(DN.bounceSig(D, book({ bidWall: [99.5, 400] }), 100, MID), null);
    assert.equal(DN.bounceSig(D, book({ bidWall: [99.5, 35] }), 100, { ...MID, wallX: 4 }), null);
});

test('заявка зникла: лишилось менше 30 % — так; рівень поза глибиною стакану — невідомо, не вихід', () => {
    const w = { side: 'bid', price: 99.5, qty: 1000 };
    assert.equal(DN.wallGone(book({ bidWall: [99.5, 400] }), w), false);
    assert.equal(DN.wallGone(book({ bidWall: [99.5, 250] }), w), true);
    assert.equal(DN.wallGone(book(), w), true);
    assert.equal(DN.wallGone(book({ n: 20 }), w), false, 'стакан не сягає 99,5');
});

test('пробій: пам’ять заявки між запусками; з’їли ≥ eat % біля ціни → вхід у бік пробою; зняли далеко від ціни — забуваємо', () => {
    let r = DN.breakStep(D, book({ askWall: [100.5, 1000] }), 100, BRK, [], 1000);
    assert.equal(r.sig, null);
    assert.deepEqual(r.list, [{ side: 'ask', price: 100.5, q0: 1000, at: 1000 }]);
    // ціна підійшла, з'їли половину — ще мало (mid: 60 %)
    r = DN.breakStep(D, book({ askWall: [100.5, 500] }), 100.45, BRK, r.list, 1001);
    assert.equal(r.sig, null); assert.equal(r.list.length, 1);
    // з'їли 70 % — вхід Long, стоп під заявкою; із пам'яті прибрано
    const r2 = DN.breakStep(D, book({ askWall: [100.5, 300] }), 100.48, BRK, r.list, 1002);
    assert.equal(r2.sig.dir, 1); assert.equal(r2.sig.level, 100.5); assert.equal(r2.sig.eaten, 70);
    assert.ok(Math.abs(r2.sig.stop - 100.5 * (1 - BRK.sl / 100)) < 1e-9);
    assert.equal(r2.list.length, 0);
    // заявку зняли, поки ціна далеко, — не пробій
    const r3 = DN.breakStep(D, book(), 100, BRK, [{ side: 'ask', price: 100.5, q0: 1000, at: 1000 }], 1002);
    assert.equal(r3.sig, null); assert.equal(r3.list.length, 0);
    // стара пам'ять (довше WALL_TTL_MIN) забувається
    assert.equal(DN.breakStep(D, book(), 100, BRK, [{ side: 'ask', price: 100.5, q0: 1000, at: 0 }], DN.WALL_TTL_MIN + 1).list.length, 0);
    // зіпсована пам'ять не ламає
    assert.deepEqual(DN.breakStep(D, book(), 100, BRK, 'x', 5), { list: [], sig: null });
});

test('стакан Bybit: розбір відповіді; помилка біржі чи порожній бік — виняток (бот пише примітку, не торгує)', async () => {
    const ok = await DN.bybitBook('ZZZUSDT', async u => (assert.match(u, /^https:\/\/api\.bybit\.com\/v5\/market\/orderbook\?category=linear&symbol=ZZZUSDT&limit=200$/), { retCode: 0, result: { b: [['99', '5']], a: [['101', '6']] } }), D);
    assert.deepEqual(ok, { bids: [[99, 5]], asks: [[101, 6]], T: undefined });
    await assert.rejects(DN.bybitBook('ZZZUSDT', async () => ({ retCode: 10001, retMsg: 'bad' }), D), /bad/);
    await assert.rejects(DN.bybitBook('ZZZUSDT', async () => ({ retCode: 0, result: { b: [], a: [] } }), D), /стакан/);
});

// ---------- через серверний бот ----------
const M0 = 29500000, NOW = (M0 + 400) * 60e3 + 30e3;
const flat = n => Array.from({ length: n }, (_, i) => [String((M0 + i) * 60e3), '100', '100.2', '99.8', '100', '1', '1000']).reverse();

function world({ strat, walls = {}, bk = () => book({ bidWall: [99.5, 1000] }) } = {}) {
    const db = { trades: [], status: null, nextId: 1, walls: JSON.parse(JSON.stringify(walls)), wallSaves: 0 };
    const calls = { orders: [], closes: [], stops: [], books: 0 };
    let pos = [], now = NOW, bookNow = bk;
    const ex = {
        positions: async () => pos, byLink: async () => null,
        filt: async () => ({ step: 0.01, minQty: 0.01, minN: 5, tick: 0.01 }),
        tradingStop: async (s, o) => { calls.stops.push({ s, ...o }); },
        limit: async (s, side, qty, px, link) => ({ link }), cancel: async () => {},
        closedPnl: async () => [{ t: now + 1e9, pnl: -0.2, q: 1e6, px: 99.4 }],
    };
    const deps = {
        A, Metrics, B, BC, SC, D, now: () => now, rand: n => new Uint8Array(n).fill(171),
        fetchJson: async url => {
            if (url.includes('/orderbook')) { calls.books++; const b = bookNow(); return { retCode: 0, result: { b: b.bids.map(x => x.map(String)), a: b.asks.map(x => x.map(String)) } }; }
            if (url.includes('/kline')) return { retCode: 0, result: { list: url.includes('end=') ? [] : flat(400) } };
            return { retCode: 0, result: { list: [{ symbol: 'ZZZUSDT', lastPrice: '100', turnover24h: '9e8', lowPrice24h: '99', highPrice24h: '101', price24hPcnt: '0' }] } };
        },
        listUsers: async () => [{ user_id: 'u1', settings: { enabled: true, exchange: 'bybit', symbols: ['ZZZUSDT'], deposit: 1000, riskPct: 1, lev: 3, maxOpen: 2, strat } }],
        openTrades: async () => db.trades.filter(t => t.status === 'opening' || t.status === 'open').map(t => ({ ...t })),
        stratTrades: async () => db.trades.filter(t => t.strategy).map(t => ({ ...t })),
        closedToday: async () => [], lastOpenAt: async () => null,
        secretsFor: async () => ({ key: 'k', secret: 's', status: 'active' }),
        makeExchange: () => ex,
        marketNotional: async (e, symbol, side, notional, lev, link) => { calls.orders.push({ symbol, side, notional }); pos = [{ symbol, amt: side === 'BUY' ? 1 : -1, entry: 100 }]; return { qty: 1, price: 100, status: 'Filled', link }; },
        closePosition: async (e, symbol) => { calls.closes.push(symbol); pos = []; return { price: 99.4 }; },
        insertTrade: async row => { const id = db.nextId++; db.trades.push({ id, ...row, created_at: new Date(now).toISOString() }); return id; },
        updateTrade: async (id, patch) => { Object.assign(db.trades.find(t => t.id === id), patch); },
        setStatus: async (uid, note) => { db.status = note; },
        addEvents: async () => {}, lockUser: async () => true, unlockUser: async () => {},
        loadWalls: async () => JSON.parse(JSON.stringify(db.walls)),
        saveWalls: async (uid, w) => { db.walls = JSON.parse(JSON.stringify(w)); db.wallSaves++; },
    };
    return { db, calls, deps, later: ms => { now += ms; }, setBook: f => { bookNow = f; } };
}

test('«Відскок від плотності» на боті: вхід Long від заявки, у плані — заявка; заявка зникла → вихід', async () => {
    const w = world({ strat: { denBounce: { p: 'mid', live: true } } });
    await runAll(w.deps);
    assert.equal(w.calls.orders.length, 1, w.db.status);
    const t = w.db.trades[0];
    assert.equal(t.strategy, 'denBounce'); assert.equal(w.calls.orders[0].side, 'BUY');
    assert.deepEqual(t.plan.wall, { side: 'bid', price: 99.5, qty: 1000 });
    assert.match(w.db.status, /«Відскок від плотності» — вхід LONG/);
    // наступна хвилина: заявка стоїть — тримаємо
    w.later(60e3); await runAll(w.deps);
    assert.equal(w.calls.closes.length, 0, w.db.status);
    // заявку зняли — виходимо
    w.setBook(() => book()); w.later(60e3); await runAll(w.deps);
    assert.deepEqual(w.calls.closes, ['ZZZUSDT']);
    assert.equal(w.db.trades[0].status, 'closed'); assert.equal(w.db.trades[0].reason, 'wall');
    assert.match(w.db.status, /заявка, від якої входили, зникла/);
});

test('результату ще немає одразу після закриття: угода без нуля, наступний запуск дочитує — і денний ліміт бачить збиток', async () => {
    const w = world({ strat: { denBounce: { p: 'mid', live: true } } });
    const ex = w.deps.makeExchange(), waits = [];
    let ready = false;
    ex.closedPnl = async () => [];
    ex.closedRange = async () => (ready ? [{ t: w.deps.now() - 60e3 + 2000, pnl: -31, q: 1, px: 99.4 }] : []);
    const closed = () => w.db.trades.filter(t => t.status === 'closed');
    Object.assign(w.deps, { sleep: async ms => { waits.push(ms); }, closedToday: async () => closed(),
        unsettled: async () => closed().filter(t => t.pnl === null).map(t => ({ ...t })), openedAfter: async () => w.db.trades.map(t => ({ ...t })) });
    await runAll(w.deps);
    w.setBook(() => book()); w.later(60e3); await runAll(w.deps);
    assert.equal(w.db.trades[0].status, 'closed'); assert.equal(w.db.trades[0].pnl, null);
    assert.equal(waits.length, 2, 'питали тричі');
    ready = true; w.later(60e3); await runAll(w.deps);
    assert.equal(w.db.trades[0].pnl, -31); assert.equal(w.db.trades[0].exit, 99.4);
    assert.match(w.db.status, /Результати з біржі дочитано: 1, разом -31\.00 USDT/);
    assert.match(w.db.status, /Денний ліміт збитку/);
});

test('«Пробій плотності» на боті: заявку запам’ятовано між запусками, після з’їдання — вхід; стакан недоступний — примітка без угоди', async () => {
    const w = world({ strat: { denBreak: { p: 'mid', live: true } }, bk: () => book({ askWall: [100.1, 1000] }) });
    await runAll(w.deps);
    assert.equal(w.calls.orders.length, 0);
    assert.deepEqual(w.db.walls.ZZZUSDT, [{ side: 'ask', price: 100.1, q0: 1000, at: M0 + 400 }]);
    w.setBook(() => book({ askWall: [100.1, 300] })); w.later(60e3); await runAll(w.deps);
    assert.equal(w.calls.orders.length, 1, w.db.status);
    assert.equal(w.calls.orders[0].side, 'BUY'); assert.equal(w.db.trades[0].strategy, 'denBreak'); assert.equal(w.db.trades[0].plan.eaten, 70);
    assert.equal(w.db.walls.ZZZUSDT, undefined, 'з’їдену заявку забуто');
    const bad = world({ strat: { denBreak: { p: 'mid', live: true } } });
    bad.deps.fetchJson = (f => async url => (url.includes('/orderbook') ? { retCode: 10006, retMsg: 'rate limit' } : f(url)))(bad.deps.fetchJson);
    await runAll(bad.deps);
    assert.equal(bad.calls.orders.length, 0);
    assert.match(bad.db.status, /ZZZUSDT: стакан не отримано \(rate limit\)/);
});

test('функція bot: density.js — побайтна копія, імпорт у index.ts, міграція дозволяє плотності й додає walls', () => {
    assert.equal(fs.readFileSync(path.join(ROOT, 'js/density/density.js'), 'utf8'), fs.readFileSync(path.join(ROOT, 'supabase/functions/bot/density.js'), 'utf8'));
    const ts = fs.readFileSync(path.join(ROOT, 'supabase/functions/bot/index.ts'), 'utf8');
    assert.match(ts, /import "\.\/density\.js";/);
    assert.match(ts, /loadWalls:/); assert.match(ts, /saveWalls:/);
    assert.match(ts, /\(19\):[\s\S]*den-live\.mjs[\s\S]*density\.js/);
    const sql = fs.readFileSync(path.join(ROOT, 'supabase/migrations/20261220210000_bot_density.sql'), 'utf8');
    for (const id of ['bos', 'dca', ...SC.LIVE_IDS, ...SC.BOOK_IDS]) assert.ok(sql.includes(`'${id}'`), id);
    assert.match(sql, /add column if not exists walls jsonb not null default '\{\}'::jsonb/);
});
