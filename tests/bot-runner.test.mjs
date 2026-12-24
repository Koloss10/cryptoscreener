// Тести одного запуску серверного бота з підробленими біржею, базою й ринковими даними: node --test tests/
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import { runAll, runUser, OPENING_TIMEOUT_MS, LOCK_MS } from '../supabase/functions/bot/runner.mjs';
import { parseBybitKlines, parseBinanceKlines, parseBybitTicker, marketRows } from '../supabase/functions/bot/market.mjs';
const require = createRequire(import.meta.url);
const A = require('../js/trade/assist-core.js');
const Metrics = require('../js/shell/metrics.js');
const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');

const NOW = Date.UTC(2026, 11, 16, 12, 0, 0);
// 130 хвилинних свічок у форматі Bybit (новіші першими): ріст, сплеск обсягу в кінці → сигнал LONG
function bybitKl(rising = true) {
    const list = Array.from({ length: 130 }, (_, i) => {
        const c = rising ? 100 + i * 0.1 : 100 + Math.sin(i / 7) * 0.05;
        return [String(NOW - (129 - i) * 60e3), String(c - 0.05), String(c + 0.2), String(c - 0.2), String(c), '10', String(i >= 125 && rising ? 9000 : 1000)];
    });
    return { retCode: 0, result: { list: list.reverse() } };
}
const ticker = { retCode: 0, result: { list: [{ lastPrice: '112.9', price24hPcnt: '0.05', turnover24h: '9e8' }] } };

function world({ trades = [], keys = { key: 'k', secret: 's', status: 'active' }, positions = [], market = 'ok', orderErr = null, byLink = null, enabled = true, symbols = ['ETHUSDT'], guards = {}, btc = 'flat' } = {}) {
    const db = { trades: trades.map((t, i) => ({ id: i + 1, ...t })), status: null, nextId: 100, locks: new Set() };
    const calls = { orders: [], closes: [], stops: [], byLink: 0, locks: [], unlocks: [] };
    const ex = {
        positions: async () => positions,
        byLink: async () => { calls.byLink++; return byLink; },
        filt: async () => ({ tick: 0.01 }),
        tradingStop: async (s, o) => calls.stops.push({ s, ...o })
    };
    const deps = {
        A, Metrics, now: () => NOW, rand: n => new Uint8Array(n).fill(171),
        fetchJson: async url => {
            if (market === 'down') throw new Error('HTTP 403');
            if (url.includes('/kline') && url.includes('BTCUSDT') && btc === 'down') throw new Error('HTTP 403');
            if (url.includes('/kline')) return bybitKl(!url.includes('BTCUSDT') || btc === 'rising');
            return ticker;
        },
        listUsers: async () => [{ user_id: 'u1', settings: { enabled, exchange: 'bybit', symbols, deposit: 1000, riskPct: 1, ...guards } }],
        openTrades: async () => db.trades.filter(t => t.status === 'opening' || t.status === 'open').map(t => ({ ...t })),
        closedToday: async () => [], lastOpenAt: async () => null,
        recentTrades: async () => db.trades.map(t => ({ ...t })),
        addEvents: async (uid, list) => { (db.events = db.events || []).push(...list); },
        secretsFor: async () => keys,
        makeExchange: () => ex,
        marketNotional: async (e, symbol, side, notional, lev, link) => { calls.orders.push({ symbol, side, notional, lev, link }); if (orderErr) throw orderErr; return { qty: 4, price: 113, status: 'Filled', link }; },
        closePosition: async (e, symbol, link) => { calls.closes.push({ symbol, link }); return { price: 98.5, qty: 4 }; },
        insertTrade: async row => { const id = db.nextId++; db.trades.push({ id, ...row, created_at: new Date(NOW).toISOString() }); return id; },
        updateTrade: async (id, patch) => { Object.assign(db.trades.find(t => t.id === id), patch); },
        setStatus: async (uid, note) => { db.status = note; },
        lockUser: async uid => { if (db.locks.has(uid)) return false; db.locks.add(uid); calls.locks.push(uid); return true; },
        unlockUser: async uid => { db.locks.delete(uid); calls.unlocks.push(uid); }
    };
    return { db, calls, deps };
}

test('enabled bot opens one trade: record «opening» first, one order, then open with entry; Bybit gets stop and take', async () => {
    const w = world();
    await runAll(w.deps);
    assert.equal(w.calls.orders.length, 1);
    const o = w.calls.orders[0];
    assert.equal(o.symbol, 'ETHUSDT'); assert.equal(o.side, 'BUY'); assert.match(o.link, /^cb[0-9a-f]{20}$/);
    const t = w.db.trades.find(x => x.link === o.link);
    assert.equal(t.status, 'open'); assert.equal(t.entry, 113); assert.equal(t.qty, 4);
    assert.equal(w.calls.stops.length, 1); assert.ok(w.calls.stops[0].sl < 113 && w.calls.stops[0].tp > 113);
    assert.match(w.db.status, /вхід LONG/);
});

test('no verified key → nothing is sent and the reason is recorded', async () => {
    for (const keys of [null, { key: 'k', secret: 's', status: 'pending' }]) {
        const w = world({ keys });
        await runAll(w.deps);
        assert.equal(w.calls.orders.length, 0);
        assert.match(w.db.status, /Немає перевіреного ключа/);
    }
});

test('disabled bot never opens, even with a signal', async () => {
    const w = world({ enabled: false });
    await runAll(w.deps);
    assert.equal(w.calls.orders.length, 0);
    assert.match(w.db.status, /вимкнено/);
});

test('exchange refusal marks the trade failed; an unknown outcome stays «opening» and is never re-sent', async () => {
    const refused = Object.assign(new Error('insufficient balance'), { expose: true });
    const w1 = world({ orderErr: refused });
    await runAll(w1.deps);
    assert.equal(w1.db.trades[0].status, 'failed');

    const w2 = world({ orderErr: new Error('timeout') });
    await runAll(w2.deps);
    assert.equal(w2.db.trades[0].status, 'opening');
    // наступний запуск: ордер не знайдено, ще рано → чекаємо; нового ордера немає
    w2.calls.orders.length = 0;
    await runAll(w2.deps);
    assert.equal(w2.calls.orders.length, 0); assert.equal(w2.calls.byLink, 1);
    assert.equal(w2.db.trades[0].status, 'opening');
});

test('an «opening» trade is confirmed by link, or failed after the timeout', async () => {
    const base = { symbol: 'ETHUSDT', side: 'long', status: 'opening', link: 'cb' + '1'.repeat(20), notional: 500, lev: 3, sl: 90, tp: 200, entry: 100 };
    const w1 = world({ trades: [{ ...base, created_at: new Date(NOW - 10e3).toISOString() }], byLink: { qty: 5, price: 100.5, status: 'Filled' }, positions: [{ symbol: 'ETHUSDT', amt: 5 }] });
    await runUser((await w1.deps.listUsers())[0], w1.deps);
    assert.equal(w1.db.trades[0].status, 'open'); assert.equal(w1.db.trades[0].entry, 100.5);
    assert.equal(w1.calls.orders.length, 0);                                             // пара вже зайнята — нового входу немає

    const w2 = world({ trades: [{ ...base, created_at: new Date(NOW - OPENING_TIMEOUT_MS - 1).toISOString() }], byLink: null });
    await runUser((await w2.deps.listUsers())[0], w2.deps);
    assert.equal(w2.db.trades[0].status, 'failed');
});

test('an open trade hitting its stop is closed with the exit price and P&L', async () => {
    const t = { symbol: 'ETHUSDT', side: 'long', status: 'open', link: 'cb' + '2'.repeat(20), notional: 500, lev: 3, sl: 200, tp: 300, entry: 250, opened_at: new Date(NOW - 60e3).toISOString() };
    const w = world({ trades: [t], positions: [{ symbol: 'ETHUSDT', amt: 2 }], enabled: false });
    await runAll(w.deps);
    assert.equal(w.calls.closes.length, 1);
    const r = w.db.trades[0];
    assert.equal(r.status, 'closed'); assert.equal(r.reason, 'sl'); assert.equal(r.exit, 98.5);
    assert.ok(r.pnl < 0);
});

test('a bot trade without a position on the exchange is marked closed (external); another position blocks that pair', async () => {
    const t = { symbol: 'ETHUSDT', side: 'long', status: 'open', link: 'cb' + '3'.repeat(20), notional: 500, lev: 3, sl: 90, tp: 130, entry: 100, opened_at: new Date(NOW - 60e3).toISOString() };
    const w = world({ trades: [t], positions: [] });
    await runAll(w.deps);
    assert.equal(w.db.trades[0].status, 'closed'); assert.equal(w.db.trades[0].reason, 'external');

    const w2 = world({ positions: [{ symbol: 'ETHUSDT', amt: 1 }] });                // ручна позиція на ETH
    await runAll(w2.deps);
    assert.equal(w2.calls.orders.length, 0);
});

test('market data down → no trade, the reason is recorded', async () => {
    const w = world({ market: 'down' });
    await runAll(w.deps);
    assert.equal(w.calls.orders.length, 0);
    assert.match(w.db.status, /Дані: ETHUSDT/);
});

test('market parsers: Bybit newest-first klines are sorted, Binance quote volume is column 7, ticker percent', async () => {
    const k = parseBybitKlines({ list: [['2', '1', '2', '0.5', '1.5', '10', '15'], ['1', '1', '1', '1', '1', '1', '1']] });
    assert.deepEqual(k.map(c => c.time), [1, 2]); assert.equal(k[1].quote, 15);
    assert.equal(parseBinanceKlines([[1, '1', '2', '0.5', '1.5', '10', 2, '15']])[0].quote, 15);
    assert.equal(parseBybitTicker({ list: [{ lastPrice: '1', price24hPcnt: '0.0123', turnover24h: '5' }] }).priceChangePercent, '1.23');
    const r = await marketRows('binance', ['ETHUSDT'], async url => url.includes('klines')
        ? Array.from({ length: 30 }, (_, i) => [i * 60e3, '1', '1.1', '0.9', '1', '1', 0, '10'])
        : { lastPrice: '1', priceChangePercent: '2', quoteVolume: '9' }, Metrics);
    assert.equal(r.rows.ETHUSDT.chg24, 2);
    await assert.rejects(marketRows('okx', ['ETHUSDT'], async () => ({}), Metrics));
});

test('bot function folder has byte-identical copies of the shared modules', () => {
    const same = (a, b) => assert.equal(fs.readFileSync(path.join(ROOT, a), 'utf8'), fs.readFileSync(path.join(ROOT, b), 'utf8'), `${b} ≠ ${a}`);
    same('js/trade/assist-core.js', 'supabase/functions/bot/assist-core.js');
    same('js/shell/metrics.js', 'supabase/functions/bot/metrics.js');
    same('supabase/functions/exchange/exchanges.ts', 'supabase/functions/bot/exchanges.ts');
    same('supabase/functions/exchange/sign.js', 'supabase/functions/bot/sign.js');
    same('js/trade/bos-core.js', 'supabase/functions/bot/bos-core.js');
    same('js/trade/bos-config.js', 'supabase/functions/bot/bos-config.js');
});

test('bot migration: off by default, RLS on, writes only via bot_save with 2FA, secrets only for the server', () => {
    const sql = fs.readFileSync(path.join(ROOT, 'supabase/migrations/20261216190000_bot.sql'), 'utf8');
    assert.match(sql, /enabled boolean not null default false/);
    assert.equal((sql.match(/enable row level security/g) || []).length, 2);
    assert.match(sql, /private\.mfa_strict\(\)/);
    assert.doesNotMatch(sql, /grant (insert|update|delete)/i);
    assert.match(sql, /grant execute on function public\.bot_due_users\(\) to service_role/);
    assert.match(sql, /grant execute on function public\.bot_cron_ok\(text\) to service_role/);
    assert.match(sql, /notional > 0 and notional <= 5000/);
    const sched = fs.readFileSync(path.join(ROOT, 'supabase/migrations/20261216190100_bot_schedule.sql'), 'utf8');
    assert.match(sched, /ozffbhmfyoerdiosbfqq\.supabase\.co\/functions\/v1\/bot/);
});

// ---------- накладання запусків: один користувач обробляється лише одним запуском ----------
test('a user already held by another run is skipped: no exchange calls, no orders', async () => {
    const w = world();
    w.db.locks.add('u1');                                                    // інший запуск ще працює
    const out = await runAll(w.deps);
    assert.deepEqual(out, [{ uid: 'u1', skipped: 'busy' }]);
    assert.equal(w.calls.orders.length, 0);
    assert.equal(w.db.status, null);                                         // навіть статус не перезаписано
    assert.equal(w.calls.unlocks.length, 0);                                 // чужу оренду не відпускаємо
});

test('two overlapping runs open at most one trade', async () => {
    const w = world();
    const slow = w.deps.marketNotional;
    w.deps.marketNotional = async (...a) => { await new Promise(r => setTimeout(r, 30)); return slow(...a); };
    await Promise.all([runAll(w.deps), runAll(w.deps)]);
    assert.equal(w.calls.orders.length, 1);
    assert.equal(w.db.trades.filter(t => t.status === 'open' || t.status === 'opening').length, 1);
});

test('the lease is released after a normal run and after an error, and asked for LOCK_MS', async () => {
    const w = world();
    let askedMs = null;
    const lock = w.deps.lockUser;
    w.deps.lockUser = async (uid, ms) => { askedMs = ms; return lock(uid, ms); };
    await runAll(w.deps);
    assert.equal(askedMs, LOCK_MS);
    assert.ok(LOCK_MS >= 120e3 && LOCK_MS <= 600e3);
    assert.deepEqual(w.calls.unlocks, ['u1']);
    assert.equal(w.db.locks.size, 0);
    const w2 = world();
    w2.deps.secretsFor = async () => { throw new Error('db down'); };
    const out = await runAll(w2.deps);
    assert.equal(out[0].error, true);
    assert.deepEqual(w2.calls.unlocks, ['u1']);
    assert.equal(w2.db.locks.size, 0);
});

test('if the lease cannot be taken (database error) the user is skipped, nothing is traded', async () => {
    const w = world();
    w.deps.lockUser = async () => { throw new Error('rpc failed'); };
    const out = await runAll(w.deps);
    assert.deepEqual(out, [{ uid: 'u1', skipped: 'lock' }]);
    assert.equal(w.calls.orders.length, 0);
});

test('lease migration: atomic take only when free or expired, server-only, index.ts uses it', () => {
    const sql = fs.readFileSync(path.join(ROOT, 'supabase/migrations/20261217060000_bot_run_lock.sql'), 'utf8');
    assert.match(sql, /add column if not exists run_lock_until timestamptz/);
    assert.match(sql, /run_lock_until is null or s\.run_lock_until < now\(\)/);
    for (const fn of ['bot_lock_user\\(uuid, integer\\)', 'bot_unlock_user\\(uuid\\)']) {
        assert.match(sql, new RegExp(`revoke all on function public\\.${fn} from public, anon, authenticated`));
        assert.match(sql, new RegExp(`grant execute on function public\\.${fn} to service_role`));
    }
    const ts = fs.readFileSync(path.join(ROOT, 'supabase/functions/bot/index.ts'), 'utf8');
    assert.match(ts, /rpc\("bot_lock_user"/);
    assert.match(ts, /rpc\("bot_unlock_user"/);
});

// ---- Журнал подій і пауза на просадці (19.12) ----
function withEvents(w, { closed = [], paused = false } = {}) {
    w.events = []; w.paused = [];
    w.deps.addEvents = async (uid, list) => { w.events.push(...list); };
    w.deps.closedSince = async () => closed;
    w.deps.pauseBot = async (uid, note) => { w.paused.push(note); };
    const lu = w.deps.listUsers;
    w.deps.listUsers = async () => (await lu()).map(u => ({ ...u, settings: { ...u.settings, _paused: paused, _ddFrom: new Date(NOW - 864e5).toISOString() } }));
    return w;
}

test('trades and errors go to the events log', async () => {
    const w = withEvents(world());
    await runAll(w.deps);
    assert.ok(w.events.some(e => e.kind === 'trade' && e.symbol === 'ETHUSDT' && /вхід LONG/.test(e.text)));
    const w2 = withEvents(world());
    w2.deps.openTrades = async () => { throw new Error('db down'); };
    await runAll(w2.deps);
    assert.ok(w2.events.some(e => e.kind === 'error' && /db down/.test(e.text)));
});

test('drawdown over the limit pauses the bot: no new entry, pause recorded once', async () => {
    const closed = [{ pnl: -120, closed_at: new Date(NOW - 3600e3).toISOString() }];   // 12 % від 1000 при межі 10 %
    const w = withEvents(world(), { closed });
    await runAll(w.deps);
    assert.equal(w.calls.orders.length, 0);
    assert.equal(w.paused.length, 1);
    assert.match(w.paused[0], /просадка/i);
    assert.ok(w.events.some(e => e.kind === 'pause'));
    assert.match(w.db.status, /пауз/i);
});

test('a paused bot opens nothing but still closes its trades on stop', async () => {
    const t = { symbol: 'ETHUSDT', side: 'long', status: 'open', entry: 120, sl: 119, tp: 130, notional: 100, lev: 1, qty: 1, link: 'cb' + 'a'.repeat(20), opened_at: new Date(NOW - 60e3).toISOString(), created_at: new Date(NOW - 60e3).toISOString() };
    const w = withEvents(world({ trades: [t], positions: [{ symbol: 'ETHUSDT', amt: 1 }] }), { paused: true });
    await runAll(w.deps);
    assert.equal(w.calls.orders.length, 0);
    assert.equal(w.calls.closes.length, 1);                // ціна 112.9 < стопа 119
    assert.equal(w.paused.length, 0);                      // уже на паузі — вдруге не ставимо
    assert.match(w.db.status, /пауз/i);
});

test('events/pause migration: own rows readable, resume needs 2FA and restarts the drawdown window', () => {
    const sql = fs.readFileSync(path.join(ROOT, 'supabase/migrations/20261219150000_bot_events_pause.sql'), 'utf8');
    assert.match(sql, /create table public\.bot_events/);
    assert.match(sql, /alter table public\.bot_events enable row level security/);
    assert.match(sql, /user_id = \(select auth\.uid\(\)\)/);
    assert.match(sql, /function public\.bot_resume\(\)[\s\S]*mfa_strict\(\)[\s\S]*dd_from = now\(\)/);
    assert.match(sql, /revoke all on function public\.bot_pause\(uuid, text\) from public, anon, authenticated/);
    assert.match(sql, /'_paused', s\.paused_at is not null/);
    const ts = fs.readFileSync(path.join(ROOT, 'supabase/functions/bot/index.ts'), 'utf8');
    for (const k of ['addEvents', 'closedSince', 'pauseBot']) assert.match(ts, new RegExp(k + ':'));
});

// ── Запобіжники (guards.mjs): спільні для помічника й стратегій ──
const minsAgo = m => new Date(NOW - m * 60e3).toISOString();
const lossRow = (symbol, m) => ({ symbol, side: 'long', status: 'closed', pnl: -2, notional: 50, lev: 2, created_at: minsAgo(m + 5), closed_at: minsAgo(m) });

test('серія збитків: нових входів немає, у журналі — одна подія паузи; без запобіжника той самий стан торгує', async () => {
    const trades = [lossRow('SOLUSDT', 30), lossRow('XRPUSDT', 1)];
    const w = world({ trades, guards: { stopsN: 2, stopsWinMin: 60, stopsPauseMin: 60 } });
    await runAll(w.deps);
    assert.equal(w.calls.orders.length, 0);
    assert.match(w.db.status, /2 збиткові угоди за 60 хв/);
    assert.equal(w.db.events.filter(e => e.kind === 'pause').length, 1);
    const free = world({ trades });
    await runAll(free.deps);
    assert.equal(free.calls.orders.length, 1);
});

test('ліміт входів на монету за добу й блок монети після збитків пропускають лише цю монету', async () => {
    const today = { symbol: 'ETHUSDT', side: 'long', status: 'closed', pnl: 1, notional: 50, lev: 2, created_at: minsAgo(60), closed_at: minsAgo(50) };
    const w = world({ trades: [today], guards: { coinDayMax: 1 } });
    await runAll(w.deps);
    assert.equal(w.calls.orders.length, 0);
    assert.match(w.db.status, /ETHUSDT: уже 1 вхід сьогодні/);
    const w2 = world({ trades: [lossRow('ETHUSDT', 20), lossRow('ETHUSDT', 10)], guards: { coinStopsN: 2, coinBlockMin: 60 } });
    await runAll(w2.deps);
    assert.equal(w2.calls.orders.length, 0);
    assert.match(w2.db.status, /монету заблоковано/);
});

test('різкий рух BTC або BTC не прочитано — нових входів немає; спокійний BTC — вхід є', async () => {
    const g = { btcMovePct: 1, btcWinMin: 15 };
    const calm = world({ guards: g });
    await runAll(calm.deps);
    assert.equal(calm.calls.orders.length, 1, calm.db.status);
    const wild = world({ guards: g, btc: 'rising' });
    await runAll(wild.deps);
    assert.equal(wild.calls.orders.length, 0);
    assert.match(wild.db.status, /BTC \+1[.,]\d+ % за 15 хв/);
    const blind = world({ guards: g, btc: 'down' });
    await runAll(blind.deps);
    assert.equal(blind.calls.orders.length, 0);
    assert.match(blind.db.status, /Ціну BTC не прочитано/);
});

test('стеля маржі: вхід, що не вміщується, не надсилається', async () => {
    const w = world({ guards: { marginCap: 5 } });
    await runAll(w.deps);
    assert.equal(w.calls.orders.length, 0);
    assert.match(w.db.status, /не вистачає маржі/);
    const big = world({ guards: { marginCap: 5000 } });
    await runAll(big.deps);
    assert.equal(big.calls.orders.length, 1);
});

test('запобіжники: угоди не прочитано — нових входів немає, але відкрита угода на стопі закривається', async () => {
    const open = { symbol: 'ETHUSDT', side: 'long', status: 'open', entry: 120, sl: 115, tp: 130, notional: 100, lev: 2, qty: 1, opened_at: minsAgo(30), created_at: minsAgo(30) };
    const w = world({ trades: [open], positions: [{ symbol: 'ETHUSDT', amt: 1 }], guards: { coinDayMax: 3 }, symbols: ['ETHUSDT', 'SOLUSDT'] });
    w.deps.recentTrades = async () => { throw new Error('db down'); };
    await runAll(w.deps);
    assert.equal(w.calls.orders.length, 0);
    assert.equal(w.calls.closes.length, 1, 'супровід відкритої угоди не зупинився');
    assert.match(w.db.status, /Запобіжники не перевірено/);
});
