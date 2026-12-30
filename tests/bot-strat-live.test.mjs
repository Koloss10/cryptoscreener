// Тести торгівлі стратегіями каталогу на серверному боті (bos-runner.mjs + strat-core.js) з підробленими біржею й базою:
// node --test tests/
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import { runAll } from '../supabase/functions/bot/runner.mjs';
const require = createRequire(import.meta.url);
const A = require('../js/trade/assist-core.js');
const Metrics = require('../js/shell/metrics.js');
const B = require('../js/trade/bos-core.js');
const BC = require('../js/trade/bos-config.js');
const SC = require('../js/trade/strat-core.js');
const X = require('../js/trade/scan-core.js');
const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');

// Боковик під рівнем 102 і пробій на свічці 401 (як у tests/strat-core.test.js): «Пробій рівня», профіль «Агресивний»
const saw = (n, p, a) => Array.from({ length: n }, (_, i) => { const x = p + (i % 2 ? a : -a) * 0.3; return [x, x + a, x - a, x, 1000]; });
const ROWS = [...saw(200, 100, 0.2), [100, 102, 99.8, 100.2, 1000], ...saw(200, 100.5, 0.2), [100.6, 102.7, 100.5, 102.6, 5000], ...saw(300, 102.8, 0.2)];
const SIG = 401;
const M0 = 29500000;
const nowAt = k => (M0 + k + 1) * 60e3 + 30e3;
function bybitList(last) {
    const out = [];
    for (let i = 0; i <= last + 1 && i < ROWS.length; i++) { const r = ROWS[i]; out.push([String((M0 + i) * 60e3), ...r.slice(0, 4).map(String), '1', String(r[4])]); }
    return out.reverse();
}

function world({ strat = { lvlBreak: { p: 'agro', live: true } }, enabled = true, exchange = 'bybit', at = SIG, trades = [], maxOpen = 1, bos = undefined, last = '102.8', symbols = ['ZZZUSDT'], guards = {} } = {}) {
    const db = { trades: trades.map((t, i) => ({ id: i + 1, ...t })), status: null, nextId: 100, events: [] };
    const calls = { orders: [], closes: [], stops: [], limits: [], cancels: [] };
    let pos = [];
    const ex = {
        positions: async () => pos,
        byLink: async () => null,
        filt: async () => ({ step: 0.01, minQty: 0.01, minN: 5, tick: 0.01 }),
        tradingStop: async (s, o) => { calls.stops.push({ s, ...o }); },
        limit: async (s, side, qty, px, link, ro) => { calls.limits.push({ s, side, qty, px, link, ro }); return { link }; },
        cancel: async (s, link) => { calls.cancels.push(link); },
        closedPnl: async () => [{ t: Date.now() + 1e9, pnl: 0.3, q: 1e6, px: 102.9 }],
    };
    const deps = {
        A, Metrics, B, BC, SC, X, now: () => nowAt(at), rand: n => new Uint8Array(n).fill(171),
        fetchJson: async url => {
            if (url.includes('/kline')) return { retCode: 0, result: { list: url.includes('end=') || !url.includes('ZZZUSDT') ? [] : bybitList(at) } };
            return { retCode: 0, result: { list: [{ symbol: 'ZZZUSDT', lastPrice: last, turnover24h: '9e8', lowPrice24h: '99', highPrice24h: '103', price24hPcnt: '0.01' }] } };
        },
        listUsers: async () => [{ user_id: 'u1', settings: { enabled, exchange, symbols, deposit: 1000, riskPct: 1, lev: 3, maxOpen, strat, ...guards, ...(bos ? { bos } : {}) } }],
        openTrades: async () => db.trades.filter(t => t.status === 'opening' || t.status === 'open').map(t => ({ ...t })),
        stratTrades: async () => db.trades.filter(t => t.strategy).map(t => ({ ...t })),
        recentTrades: async () => db.trades.map(t => ({ ...t })),
        closedToday: async () => [], lastOpenAt: async () => null,
        secretsFor: async () => ({ key: 'k', secret: 's', status: 'active' }),
        makeExchange: () => ex,
        marketNotional: async (e, symbol, side, notional, lev, link) => { calls.orders.push({ symbol, side, notional, lev, link }); pos = [...pos, { symbol, amt: 0.97 }]; return { qty: 0.97, price: 102.85, status: 'Filled', link }; },
        closePosition: async (e, symbol, link) => { calls.closes.push({ symbol, link }); pos = pos.filter(p => p.symbol !== symbol); return { price: 102.9 }; },
        insertTrade: async row => { const id = db.nextId++; db.trades.push({ id, ...row, created_at: new Date(nowAt(at)).toISOString() }); return id; },
        updateTrade: async (id, patch) => { Object.assign(db.trades.find(t => t.id === id), patch); },
        setStatus: async (uid, note) => { db.status = note; },
        addEvents: async (uid, list) => { db.events.push(...list); },
        lockUser: async () => true, unlockUser: async () => {},
    };
    return { db, calls, deps, ex, setAt: k => { at = k; } };
}

test('вхід «Пробою рівня»: запис до ордера, сума за ризиком бота (≤ 100 $), стоп на біржі, план зі стратегією й профілем', async () => {
    const w = world();
    await runAll(w.deps);
    assert.equal(w.calls.orders.length, 1, w.db.status);
    const o = w.calls.orders[0], t = w.db.trades[0];
    assert.equal(o.symbol, 'ZZZUSDT'); assert.equal(o.side, 'BUY'); assert.equal(o.notional, 100); assert.equal(o.lev, 3);
    assert.equal(t.strategy, 'lvlBreak'); assert.equal(t.status, 'open');
    assert.equal(t.plan.strat, 'lvlBreak'); assert.equal(t.plan.prof, 'agro'); assert.equal(t.plan.sig, M0 + SIG);
    assert.ok(t.plan.stop < 102 && t.plan.stop > 101, 'стоп під рівнем');
    assert.equal(t.plan.opt.timerMin, 120);
    assert.equal(w.calls.stops.length, 1); assert.equal(w.calls.stops[0].sl, Math.round(t.plan.stop * 100) / 100);
    assert.match(w.db.status, /«Пробій рівня» — вхід LONG на 100 USDT/);
    assert.ok(w.db.events.some(e => e.kind === 'trade' && e.symbol === 'ZZZUSDT'));
});

test('профіль «Свій»: бот входить і веде угоду за числами власника', async () => {
    const w = world({ strat: { lvlBreak: { p: 'agro', live: true, own: { rr: 3, tmr: 45 } } } }), b = world();
    await runAll(w.deps); await runAll(b.deps);
    const t = w.db.trades[0].plan, t0 = b.db.trades[0].plan;
    assert.equal(t.prof, 'own'); assert.equal(t.opt.timerMin, 45); assert.equal(t.stop, t0.stop);
    assert.ok(Math.abs((t.target - t.entry) / (t.entry - t.stop) - 3) < 1e-6);
    // фільтр обсягу, якого цей сплеск не проходить, — входу немає
    const no = world({ strat: { lvlBreak: { p: 'agro', live: true, own: { volX: 20 } } } });
    await runAll(no.deps);
    assert.equal(no.calls.orders.length, 0);
});

test('без live, на Binance, з вимкненим ботом, з непідтримуваною стратегією — входу немає', async () => {
    for (const o of [{ strat: { lvlBreak: { p: 'agro', live: false } } }, { exchange: 'binance' }, { enabled: false },
        { strat: { denBreak: { live: true } } }, { strat: { lvlBreak: { p: 'agro', live: 'true' } } }]) {
        const w = world(o);
        await runAll(w.deps);
        assert.equal(w.calls.orders.length, 0, JSON.stringify(o) + ' ' + w.db.status);
    }
    const w = world({ exchange: 'binance' });
    await runAll(w.deps);
    assert.match(w.db.status, /лише на Bybit Demo/);
});

test('одна спроба на свічку, пауза після угоди, ліміт угод одночасно', async () => {
    const w = world();
    w.deps.marketNotional = async (e, symbol, side, notional, lev, link) => { w.calls.orders.push({ link }); const er = new Error('rejected'); er.expose = true; throw er; };
    await runAll(w.deps); await runAll(w.deps);
    assert.equal(w.calls.orders.length, 1);
    // угода цієї стратегії на монеті закрилась 5 хв тому — пауза профілю 15 хв
    const recent = { strategy: 'lvlBreak', symbol: 'ZZZUSDT', status: 'closed', closed_at: new Date(nowAt(SIG) - 5 * 60e3).toISOString(), plan: { sig: 1 } };
    const w2 = world({ trades: [recent] });
    await runAll(w2.deps);
    assert.equal(w2.calls.orders.length, 0);
    // уже відкрито стільки угод, скільки дозволено
    const other = { strategy: 'bos', symbol: 'QQQUSDT', status: 'opening', plan: { sig: 1 } };
    const w3 = world({ trades: [other] });
    await runAll(w3.deps);
    assert.equal(w3.calls.orders.length, 0);
    assert.match(w3.db.status, /відкрито 1 з 1/);
});

test('супровід: помічник не чіпає угоду стратегії; через 2 год модель закриває її за таймером профілю', async () => {
    const w = world();
    await runAll(w.deps);
    const t = w.db.trades[0];
    t.sl = 200;                                         // помічник закрив би «за стопом», якби вів цю угоду
    w.setAt(SIG + 30);
    await runAll(w.deps);
    assert.equal(t.status, 'open', w.db.status);
    assert.equal(w.calls.closes.length, 0);
    w.setAt(SIG + 125);
    await runAll(w.deps);
    assert.equal(t.status, 'closed', w.db.status); assert.equal(t.reason, 'timer');
    assert.equal(w.calls.closes.length, 1); assert.equal(w.calls.closes[0].link, t.link + 'x');
    assert.equal(t.pnl, 0.3);
    assert.equal(w.calls.orders.length, 1);             // після виходу — пауза, нового входу на тих самих свічках немає
});

test('ціна відкотилась після сигналу: наступний запуск не «виконує» тейки за закриттям свічки сигналу', async () => {
    // сигнал закрився на 102,6, а входимо за 102,05: тейк від нижчої ціни входу нижчий за це закриття.
    // Свічка входу — наступна після сигналу; поки вона не закрилась, модель угоди нічого не вирішує.
    const w = world({ last: '102.05' });
    await runAll(w.deps);
    assert.equal(w.calls.orders.length, 1, w.db.status);
    const t = w.db.trades[0];
    assert.ok(t.plan.target < 102.6, 'тейк нижчий за закриття свічки сигналу: ' + t.plan.target);
    await runAll(w.deps);                               // той самий час, свічка входу ще формується
    assert.equal(t.status, 'open', w.db.status);
    assert.equal(w.calls.closes.length, 0);
    assert.equal(t.plan.t, M0 + SIG + 1, 'свічка входу — наступна після сигналу');
});

test('коли торгує стратегія каталогу, сигнал помічника нових угод не відкриває', async () => {
    const w = world({ strat: { lvlBreak: { p: 'agro', live: true } } });
    let seen = null;
    const decide0 = w.deps.A.signalFor;
    w.deps.A = { ...A, signalFor: (...a) => { seen = true; return decide0(...a); } };
    await runAll(w.deps);
    assert.equal(seen, null);
});

test('функція bot: копія strat-core.js побайтно однакова, імпорт у index.ts, міграція дозволяє нові стратегії', () => {
    assert.equal(fs.readFileSync(path.join(ROOT, 'js/trade/strat-core.js'), 'utf8'), fs.readFileSync(path.join(ROOT, 'supabase/functions/bot/strat-core.js'), 'utf8'));
    const ts = fs.readFileSync(path.join(ROOT, 'supabase/functions/bot/index.ts'), 'utf8');
    assert.ok(ts.indexOf('import "./bos-core.js"') < ts.indexOf('import "./strat-core.js"'));
    assert.match(ts, /SC,/);
    assert.match(ts, /\.not\("strategy", "is", null\)/);
    const sql = fs.readFileSync(path.join(ROOT, 'supabase/migrations/20261219190000_bot_strat.sql'), 'utf8');
    for (const id of ['bos', ...SC.LIVE_IDS]) assert.ok(sql.includes(`'${id}'`), id);
});

test('монети стратегії: свої монети замість пар бота; не вибрано — пари бота', async () => {
    const own = world({ symbols: ['BTCUSDT'], strat: { lvlBreak: { p: 'agro', live: true, syms: ['ZZZUSDT'] } } });
    await runAll(own.deps);
    assert.equal(own.calls.orders.length, 1, own.db.status);
    assert.equal(own.calls.orders[0].symbol, 'ZZZUSDT');
    const other = world({ symbols: ['ZZZUSDT'], strat: { lvlBreak: { p: 'agro', live: true, syms: ['BTCUSDT'] } } });
    await runAll(other.deps);
    assert.equal(other.calls.orders.length, 0, 'ZZZ не вибрано для стратегії — по ній не входить');
    const dflt = world({ symbols: ['ZZZUSDT'], strat: { lvlBreak: { p: 'agro', live: true } } });
    await runAll(dflt.deps);
    assert.equal(dflt.calls.orders.length, 1);
});

test('монета з відкритою угодою іншої стратегії зайнята: друга угода на ту саму монету не відкривається', async () => {
    const w = world({ maxOpen: 3, strat: { lvlBreak: { p: 'agro', live: true, syms: ['ZZZUSDT'] } },
        trades: [{ symbol: 'ZZZUSDT', side: 'long', status: 'open', strategy: 'dca', notional: 20, qty: 0.2, entry: 102, link: 'cb' + 'a'.repeat(20),
            plan: { v: 1, kind: 'dca' }, created_at: new Date(nowAt(SIG) - 60e3).toISOString(), opened_at: new Date(nowAt(SIG) - 60e3).toISOString() }] });
    await runAll(w.deps);
    assert.equal(w.calls.orders.length, 0, w.db.status);
});

test('багато монет: пошук сигналів зупиняється на межі часу запуску й пише про це', async () => {
    const w = world({ strat: { lvlBreak: { p: 'agro', live: true, syms: ['AAAUSDT', 'BBBUSDT', 'ZZZUSDT'] } } });
    let t = nowAt(SIG);
    w.deps.now = () => t;
    const fj = w.deps.fetchJson;
    w.deps.fetchJson = async url => { if (url.includes('/kline')) t += 50e3; return fj(url); };
    const seen = [];
    w.deps.fetchJson = async url => { if (url.includes('/kline')) { t += 50e3; if (!url.includes('end=') && url.includes('limit=1000')) seen.push(new URL(url).searchParams.get('symbol')); } return fj(url); };
    for (let k = 0; k < 3; k++) { t = nowAt(SIG - 3 + k); await runAll(w.deps); }
    assert.equal(w.calls.orders.length, 0);
    assert.match(w.db.status, /перевірено 1 з 3 монет, решта — наступних запусків/);
    assert.deepEqual([...new Set(seen)].sort(), ['AAAUSDT', 'BBBUSDT', 'ZZZUSDT'], 'за три запуски черга дійшла до всіх монет: ' + seen);
});

test('запобіжники для стратегій: стеля маржі й блок монети після збитків', async () => {
    // 100 USDT при плечі 3 → маржа ≈ 33 USDT
    const tight = world({ guards: { marginCap: 30 } });
    await runAll(tight.deps);
    assert.equal(tight.calls.orders.length, 0);
    assert.match(tight.db.status, /«Пробій рівня» пропущено — маржа 33 USDT/);
    const ok = world({ guards: { marginCap: 40 } });
    await runAll(ok.deps);
    assert.equal(ok.calls.orders.length, 1, ok.db.status);
    const t0 = new Date(nowAt(SIG)).getTime();
    const loss = m => ({ strategy: 'lvlBreak', symbol: 'ZZZUSDT', status: 'closed', pnl: -1, notional: 50, lev: 3, plan: { sig: 1 },
        created_at: new Date(t0 - (m + 30) * 60e3).toISOString(), closed_at: new Date(t0 - m * 60e3).toISOString() });
    const cold = world({ trades: [loss(100), loss(40)], guards: { coinStopsN: 2, coinBlockMin: 240 } });
    await runAll(cold.deps);
    assert.equal(cold.calls.orders.length, 0);
    assert.match(cold.db.status, /ZZZUSDT: 2 збитки за 240 хв — монету заблоковано/);
});

test('свої виходи стратегії: стоп у % від входу на біржі, тейки сіткою в тіках біржі, трейлінг і беззбиток — у плані', async () => {
    const exits = { on: true, sl: { v: 1, u: 'pct' }, tp: { v: 40, u: 'tick' }, grid: 2, gridPct: 50, be: 1, beOff: 0.1, tr: { v: 0.5, u: 'pct' }, trFrom: { v: 1, u: 'natr' }, tmr: 0 };
    const w = world({ strat: { lvlBreak: { p: 'agro', live: true, exits } } });
    await runAll(w.deps);
    assert.equal(w.calls.orders.length, 1, w.db.status);
    const t = w.db.trades[0], e = t.plan.entry;
    assert.ok(Math.abs(t.plan.stop - e * 0.99) < 1e-9, 'стоп 1 % від входу');
    assert.ok(Math.abs(t.plan.target - (e + 0.4)) < 1e-9, '40 тіків по 0,01');
    assert.equal(t.plan.takes.length, 2);
    assert.equal(t.plan.opt.grid, 2); assert.equal(t.plan.opt.gridPct, 50); assert.equal(t.plan.opt.beAfter, 1); assert.equal(t.plan.opt.beOff, 0.1);
    assert.ok(Math.abs(t.plan.opt.trailNatr - e * 0.005 / t.plan.u) < 1e-9, 'трейлінг 0,5 % у NATR угоди');
    assert.equal(t.plan.opt.timerMin, 'Inf', 'без таймера');
    assert.equal(w.calls.stops[0].sl, Math.round(t.plan.stop * 100) / 100, 'стоп на біржі = свій стоп');
    assert.deepEqual(w.calls.limits.map(l => l.px), t.plan.takes.map(x => Math.round(x * 100) / 100), 'тейки сіткою лімітами');
    assert.deepEqual(w.calls.limits.map(l => l.qty), [0.24, 0.24], 'дві частини по 25 %, решта — стоп або трейлінг');
});

// ---------- «Де шукати» (scan-core.js) ----------
const scanned = (scan, o = {}) => world({ strat: { lvlBreak: { p: 'agro', live: true, scan: { on: true, ...scan } } }, ...o });
const ordersOf = async w => { await runAll(w.deps); return w.calls.orders.length; };

test('«Де шукати»: весь ринок — монета не зі списку бота; чорний список її прибирає', async () => {
    const w = scanned({ mode: 'market' }, { symbols: ['BTCUSDT'] });
    assert.equal(await ordersOf(w), 1, w.db.status);
    assert.equal(w.calls.orders[0].symbol, 'ZZZUSDT');
    const bl = scanned({ mode: 'market', bl: ['ZZZUSDT'] }, { symbols: ['BTCUSDT'] });
    assert.equal(await ordersOf(bl), 0);
    assert.match(bl.db.status, /«Пробій рівня»: жодна монета не проходить фільтри/);
});

test('«Де шукати»: фільтр тікера відсіює монету до завантаження свічок', async () => {
    const flt = from => [{ m: 'vol24', from, to: null }];
    assert.equal(await ordersOf(scanned({ flt: flt(5e8) })), 1);
    const w = scanned({ flt: flt(1e9) });                              // обсяг ZZZ — 9e8
    const urls = [], f0 = w.deps.fetchJson;
    w.deps.fetchJson = u => { urls.push(u); return f0(u); };
    assert.equal(await ordersOf(w), 0);
    const kl = urls.filter(u => u.includes('/kline') && u.includes('limit=1000'));
    assert.deepEqual(kl, [], 'свічки для стратегії не завантажувались');
});

test('«Де шукати»: фільтр за свічками перевіряється на сигналі, причина — у статусі; тренд рахується в бік угоди', async () => {
    assert.equal(await ordersOf(scanned({ flt: [{ m: 'dir4h', from: 1, to: null }] })), 1, 'ціна за 4 год зросла, угода — лонг');
    const w = scanned({ flt: [{ m: 'dir4h', from: null, to: 0 }] });
    assert.equal(await ordersOf(w), 0);
    assert.match(w.db.status, /ZZZUSDT: сигнал «Пробій рівня» пропущено — Тренд 4 год у бік угоди/);
    assert.equal(w.db.trades.length, 0, 'запису в базі немає');
});

test('«Де шукати»: поза розкладом нових входів немає, а відкрита угода супроводжується', async () => {
    const h = new Date(nowAt(SIG)).getUTCHours(), day = new Date(nowAt(SIG)).getUTCDay();
    assert.equal(await ordersOf(scanned({ h: [h, h + 1] })), 1);
    const off = scanned({ h: [(h + 2) % 23, (h + 2) % 23 + 1] });
    assert.equal(await ordersOf(off), 0);
    assert.match(off.db.status, /поза розкладом/);
    assert.equal(await ordersOf(scanned({ days: day % 6 ? 'we' : 'wd' })), 0);
    // угоду відкрито в дозволений час, далі розклад «закрився»: таймер профілю все одно її закриває
    const w = scanned({ h: [h, h + 1] });
    await runAll(w.deps);
    w.setAt(SIG + 125);
    await runAll(w.deps);
    assert.equal(w.db.trades[0].status, 'closed', w.db.status);
});

test('«Де шукати»: немає даних для фільтра — входу немає', async () => {
    const w = scanned({ flt: [{ m: 'pos24', from: 0, to: 100 }] }), f0 = w.deps.fetchJson;
    w.deps.fetchJson = async u => { const j = await f0(u); if (u.includes('/tickers')) for (const t of j.result.list) delete t.highPrice24h; return j; };
    assert.equal(await ordersOf(w), 0);
});

test('«Де шукати» для усереднення: фільтр діє, «весь ринок» ігнорується', () => {
    const l = SC.liveList({ dca: { p: 'mid', live: true, scan: { on: true, mode: 'market', flt: [{ m: 'natr', from: 1 }] } } });
    assert.deepEqual(l[0].scan, { on: true, flt: [{ m: 'natr', from: 1, to: null }] });
});

const losing = (n, pnl, strategy = 'lvlBreak') => Array.from({ length: n }, () => ({ strategy, pnl }));
function withPause(w, { closed = [], mark = null } = {}) {
    const asked = [], paused = [], list = w.deps.listUsers;
    w.deps.listUsers = async () => (await list()).map(x => ({ ...x, settings: { ...x.settings, ...(mark ? { _stratPause: mark } : {}) } }));
    w.deps.stratClosed = async (uid, id, from, n) => { asked.push({ id, from, n }); if (closed instanceof Error) throw closed; return closed.filter(t => t.strategy === id).slice(0, n); };
    w.deps.pauseStrat = async (uid, id, note) => { paused.push({ id, note }); };
    return { asked, paused };
}

test('автопауза: стратегія, що програє, не входить; подія й причина — один раз; сигнал — у «Пропусках»', async () => {
    const w = world({ guards: { stratN: 5, stratLoss: 2 } }), p = withPause(w, { closed: losing(5, -0.5) }), setups = [];
    w.deps.saveSetups = async (uid, l) => { setups.push(...l); };
    await runAll(w.deps);
    assert.equal(w.calls.orders.length, 0);
    assert.deepEqual(p.paused.map(x => x.id), ['lvlBreak']);
    assert.equal(w.db.events.filter(e => e.kind === 'pause').length, 1);
    assert.match(w.db.status, /«Пробій рівня» на паузі/);
    assert.equal(setups[0].reason, 'losing');
});

test('автопауза: поставлена діє й коли запобіжник вимкнули; після «Відновити» рахуються лише нові угоди', async () => {
    const w = world(), p = withPause(w, { mark: { lvlBreak: { at: '2026-12-30T00:00:00Z' } } });
    await runAll(w.deps);
    assert.equal(w.calls.orders.length, 0); assert.equal(p.paused.length, 0);
    assert.equal(w.db.events.filter(e => e.kind === 'pause').length, 0, 'подія лише в мить паузи');
    const back = world({ guards: { stratN: 5, stratLoss: 2 } }), q = withPause(back, { mark: { lvlBreak: { from: '2026-12-30T01:00:00Z' } } });
    await runAll(back.deps);
    assert.deepEqual(q.asked, [{ id: 'lvlBreak', from: '2026-12-30T01:00:00Z', n: 5 }]);
    assert.equal(back.calls.orders.length, 1, back.db.status);
});

test('автопауза: інша стратегія торгує далі; угоди не прочитано — входу немає, але й паузи немає', async () => {
    const strat = { lvlBreak: { p: 'agro', live: true }, impFade: { p: 'calm', live: true } };
    const w = world({ strat, guards: { stratN: 5, stratLoss: 2 } }), p = withPause(w, { closed: losing(5, -0.5, 'impFade') });
    await runAll(w.deps);
    assert.deepEqual(p.paused.map(x => x.id), ['impFade']);
    assert.equal(w.calls.orders.length, 1, w.db.status);
    const bad = world({ guards: { stratN: 5 } }), q = withPause(bad, { closed: new Error('db') });
    await runAll(bad.deps);
    assert.equal(bad.calls.orders.length, 0); assert.equal(q.paused.length, 0);
    assert.match(bad.db.status, /останні угоди не прочитано/);
});

test('автопауза не входить в «Усереднення», але відкриту угоду стратегії бот веде далі', async () => {
    const dca = world({ strat: { dca: { p: 'calm', live: true } } }); withPause(dca, { mark: { dca: { at: 'x' } } });
    await runAll(dca.deps);
    assert.equal(dca.calls.orders.length, 0);
    const free = world({ strat: { dca: { p: 'calm', live: true } } }); withPause(free);
    await runAll(free.deps);
    assert.equal(free.calls.orders.length, 1, 'без паузи входить: ' + free.db.status);
    const w = world(); await runAll(w.deps);
    withPause(w, { mark: { lvlBreak: { at: 'x' } } }); w.setAt(SIG + 130);
    await runAll(w.deps);
    assert.equal(w.db.trades[0].status, 'closed');
});

test('замалий тейк: ордера немає, у «Пропусках» — причина; комісії закриття записано', async () => {
    const w = world({ guards: { tpFeeX: 20 } }), setups = [];
    w.deps.saveSetups = async (uid, l) => { setups.push(...l); };
    await runAll(w.deps);
    assert.equal(w.calls.orders.length, 0); assert.equal(w.db.trades.length, 0);
    assert.equal(setups[0].reason, 'fee'); assert.match(w.db.status, /замалий для комісій/);
    const c = world();
    c.ex.closedRange = async (sym, from, to) => { assert.ok(to > from); return [{ t: from + 1, pnl: 0.3, q: 1e6, px: 102.9, fee: 0.11 }]; };
    await runAll(c.deps); c.setAt(SIG + 130); await runAll(c.deps);
    assert.equal(c.db.trades[0].fee, 0.11);
});
