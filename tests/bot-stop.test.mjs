// «Зупинити й чекати» / «Закрити зараз»: бот закриває позначені угоди (bot_trades.close_req). Біржа й база підроблені: node --test tests/
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import { runAll } from '../supabase/functions/bot/runner.mjs';
const require = createRequire(import.meta.url);
const A = require('../js/trade/assist-core.js'), Metrics = require('../js/shell/metrics.js'), B = require('../js/trade/bos-core.js');
const BC = require('../js/trade/bos-config.js'), SC = require('../js/trade/strat-core.js'), X = require('../js/trade/scan-core.js');

const NOW = Date.UTC(2026, 11, 25, 12, 0, 30), iso = ms => new Date(ms).toISOString();
const ASK = iso(NOW - 20e3), L = c => 'cb' + c.repeat(20);
const CAT = { symbol: 'ZZZUSDT', side: 'long', status: 'open', exchange: 'bybit', strategy: 'lvlBreak', notional: 100, qty: 1, entry: 100, link: L('a'),
    created_at: iso(NOW - 6e5), opened_at: iso(NOW - 6e5), close_req: ASK, plan: { v: 1, strat: 'lvlBreak', dir: 1, entry: 100, stop: 98, target: 104, t: Math.floor(NOW / 6e4) - 10, legs: [0, 1], opt: {} } };
const DCA = { ...CAT, symbol: 'DDDUSDT', strategy: 'dca', link: L('b'), plan: { v: 1, kind: 'dca', dir: 1, steps: [{ k: 1 }, { k: 2 }], rungs: [], tpLink: L('b') + 'p1' } };
const HELP = { ...CAT, symbol: 'ETHUSDT', strategy: null, plan: null, link: L('c') };

// Біржа: fills — яку частку позиції закриває кожен наступний ордер (решта ордерів — повністю)
function world({ trades = [], fills = [], fail = {}, enabled = false, exchange = 'bybit', strat = {}, byLink = null } = {}) {
    const db = { trades: trades.map((t, i) => ({ id: i + 1, ...t })), status: '', events: [] }, calls = { seq: [], orders: [] };
    let pos = db.trades.filter(t => t.exchange === exchange).map(t => ({ symbol: t.symbol, amt: t.side === 'long' ? t.qty : -t.qty }));
    const ex = {
        positions: async s => pos.filter(p => !s || p.symbol === s).map(p => ({ ...p })), byLink: async () => byLink, filt: async () => ({ step: 0.01, minQty: 0.01, minN: 5, tick: 0.01 }),
        tradingStop: async () => { calls.seq.push('stop'); }, limit: async () => { calls.seq.push('limit'); return {}; },
        cancel: async (s, link) => { if (fail.cancel) throw new Error('timeout'); calls.seq.push('cancel ' + link.slice(-2)); },
        closedPnl: async () => (fail.pnl ? [] : [{ t: NOW + 1e6, pnl: -0.7, q: 1e6, px: 99.3 }]),
    };
    const deps = {
        A, Metrics, B, BC, SC, X, now: () => NOW, rand: n => crypto.getRandomValues(new Uint8Array(n)),
        fetchJson: async url => ({ retCode: 0, result: { list: url.includes('/kline') ? [] : [{ symbol: 'ETHUSDT', lastPrice: '99', price24hPcnt: '0', turnover24h: '9e8' }] } }),
        listUsers: async () => [{ user_id: 'u1', settings: { enabled, exchange, symbols: ['ETHUSDT'], deposit: 1000, riskPct: 1, strat } }],
        openTrades: async () => db.trades.filter(t => ['opening', 'open'].includes(t.status)).map(t => ({ ...t })),
        stratTrades: async () => db.trades.filter(t => t.strategy).map(t => ({ ...t })), recentTrades: async () => [],
        closedToday: async () => [], lastOpenAt: async () => null, secretsFor: async () => ({ key: 'k', secret: 's', status: 'active' }), makeExchange: () => ex,
        marketNotional: async () => { calls.orders.push('in'); return { qty: 1, price: 1 }; },
        closePosition: async (e, symbol, link) => {
            const p = pos.find(x => x.symbol === symbol); if (!p) return null;
            if (fail.close) throw new Error('network');
            if (calls.orders.includes(link)) throw Object.assign(new Error('dup'), { code: 110072 });
            calls.orders.push(link); calls.seq.push('close ' + symbol);
            const part = fills.length ? fills.shift() : 1;
            pos = pos.map(x => (x === p ? { ...x, amt: +(x.amt * (1 - part)).toFixed(6) } : x)).filter(x => x.amt !== 0);
            if (fail.after) throw new Error('timeout');
            return { price: 99 };
        },
        insertTrade: async row => { if (fail.insert) throw fail.insert; db.trades.push({ id: 50, ...row }); return 50; },
        updateTrade: async (id, p) => { if (fail.db && p.status === 'closed') throw new Error('db'); Object.assign(db.trades.find(t => t.id === id), p); },
        setStatus: async (u, n) => { db.status = n; }, addEvents: async (u, l) => { db.events.push(...l); }, lockUser: async () => true, unlockUser: async () => {},
    };
    return { db, calls, fail, deps, run: () => runAll(deps), setPos: p => { pos = p; } };
}

test('угода стратегії: позицію закрито, тейки знято, причина «закрито вами», результат з біржі', async () => {
    const w = world({ trades: [CAT] });
    await w.run();
    const t = w.db.trades[0];
    assert.equal(t.status, 'closed'); assert.equal(t.reason, 'manual'); assert.equal(t.pnl, -0.7);
    assert.equal(w.calls.orders.length, 1); assert.equal(w.calls.seq.filter(x => x.startsWith('cancel')).length, 2);
    assert.ok(w.db.events.some(e => e.symbol === 'ZZZUSDT' && /на ваше прохання/.test(e.text)));
    await w.run();
    assert.equal(w.calls.orders.length, 1, 'другий запуск нічого не надсилає');
});

test('без прохання зупинений бот угоду не закриває', async () => {
    const w = world({ trades: [{ ...HELP, close_req: null, sl: 90, tp: 120 }] });
    await w.run();
    assert.equal(w.db.trades[0].status, 'open'); assert.equal(w.calls.orders.length, 0);
});

test('закривається лише позначене: інші угоди бот веде далі', async () => {
    const w = world({ enabled: true, trades: [HELP, { ...CAT, close_req: null, symbol: 'KEEPUSDT', link: L('d') }] });
    await w.run();
    assert.deepEqual(w.calls.seq.filter(x => x.startsWith('close')), ['close ETHUSDT']);
    assert.equal(w.db.trades[1].status, 'open');
});

test('частково закрита угода лишається відкритою, решту закриває наступний запуск новим ордером', async () => {
    for (const t of [CAT, HELP, DCA]) {
        const w = world({ trades: [t], fills: [0.4] });
        await w.run();
        assert.equal(w.db.trades[0].status, 'open', t.symbol); assert.match(w.db.status, /закрито не все/);
        await w.run();
        assert.equal(w.db.trades[0].status, 'closed'); assert.equal(w.db.trades[0].reason, 'manual'); assert.equal(w.calls.orders.length, 2);
    }
});

test('збій звʼязку: угода відкрита, повтор наступного запуску; відповідь загубилась після закриття — другого ордера немає', async () => {
    for (const t of [CAT, HELP, DCA]) {
        const w = world({ trades: [t], fail: { close: true } });
        await w.run(); assert.equal(w.db.trades[0].status, 'open', t.symbol);
        w.fail.close = false; await w.run(); assert.equal(w.db.trades[0].status, 'closed');
        const lost = world({ trades: [t], fail: { after: true } });
        await lost.run(); assert.equal(lost.db.trades[0].status, 'open');
        await lost.run(); assert.equal(lost.db.trades[0].status, 'closed'); assert.equal(lost.db.trades[0].reason, 'manual');
        assert.equal(lost.calls.orders.length, 1);
    }
});

test('база не записала закриття: наступний запуск дописує без нового ордера', async () => {
    const w = world({ trades: [CAT], fail: { db: true } });
    await w.run(); assert.equal(w.db.trades[0].status, 'open');
    w.fail.db = false; await w.run();
    assert.equal(w.db.trades[0].status, 'closed'); assert.equal(w.calls.orders.length, 1);
});

test('усереднення: спершу знято всі ордери, тоді закрито; не знято — позицію не чіпаємо; нових ордерів немає', async () => {
    const w = world({ trades: [DCA] });
    await w.run();
    assert.deepEqual(w.calls.seq, ['cancel d1', 'cancel d2', 'cancel p1', 'close DDDUSDT']);
    const bad = world({ trades: [DCA], fail: { cancel: true } });
    await bad.run();
    assert.equal(bad.calls.orders.length, 0); assert.equal(bad.db.trades[0].status, 'open');
    bad.fail.cancel = false; await bad.run(); assert.equal(bad.db.trades[0].status, 'closed');
});

test('незавершений вхід закривається, щойно біржа його підтвердила', async () => {
    const w = world({ trades: [{ ...CAT, status: 'opening' }], byLink: { status: 'Filled', price: 100, qty: 1 } });
    await w.run();
    assert.equal(w.db.trades[0].status, 'closed'); assert.equal(w.db.trades[0].reason, 'manual');
});

test('угода іншої біржі: не «закрита», а чекає, доки біржу повернуть', async () => {
    for (const t of [HELP, CAT, { ...HELP, close_req: null }]) {
        const w = world({ trades: [t], exchange: 'binance' });
        await w.run();
        assert.equal(w.db.trades[0].status, 'open'); assert.equal(w.calls.orders.length, 0); assert.match(w.db.status, /іншій біржі/);
    }
});

test('бота зупинено посеред запуску: база не записує угоду — ордера немає', async () => {
    const Bars = Array.from({ length: 130 }, (_, i) => { const c = 100 + i * 0.1; return [String(NOW - (129 - i) * 6e4), String(c - 0.05), String(c + 0.2), String(c - 0.2), String(c), '10', String(i >= 125 ? 9000 : 1000)]; }).reverse();
    const go = insert => { const w = world({ enabled: true, fail: { insert } }); w.deps.fetchJson = async url => ({ retCode: 0, result: { list: url.includes('/kline') ? Bars : [{ symbol: 'ETHUSDT', lastPrice: '112.9', price24hPcnt: '0.05', turnover24h: '9e8' }] } }); return w; };
    const ok = go(null); await ok.run(); assert.equal(ok.calls.orders.length, 1);
    const w = go(new Error('bot stopped')); await w.run();
    assert.equal(w.calls.orders.length, 0); assert.match(w.db.status, /щойно зупинено/);
});

test('міграція: 2FA, лише свої угоди, без доступу для гостя', () => {
    const sql = fs.readFileSync(new URL('../supabase/migrations/20261225030000_bot_stop.sql', import.meta.url), 'utf8');
    assert.match(sql, /private\.mfa_strict\(\)/); assert.match(sql, /revoke all on function public\.bot_stop\(boolean, text\) from public, anon/);
    assert.match(sql, /where user_id = uid and status in \('opening', 'open'\) and close_req is null/);
});
