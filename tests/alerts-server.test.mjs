// Тести серверних алертів: правила, перевірка умов, ринкові парсери, один запуск з підробленими біржею, базою й Telegram.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import { parseBybitTickers, parseBinanceTickers, parseBybitOi, parseBinanceOi, bybitBook, loadUniverse } from '../supabase/functions/alerts/market.mjs';
import { runAlerts, messageFor, MAX_HITS_PER_RULE } from '../supabase/functions/alerts/runner.mjs';
const require = createRequire(import.meta.url);
const Metrics = require('../js/shell/metrics.js');
const Density = require('../js/density/density.js');
const RowExtras = require('../js/shell/row-extras.js');
const AlertRules = require('../js/alerts/alert-rules.js');
const { normalizeRule, ruleSymbols, evaluate, diffListings, telegramText, LIMITS } = AlertRules;
const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const NOW = Date.UTC(2026, 11, 16, 12, 0, 0);

test('normalizeRule: безпечні межі, невідоме відкидається', () => {
    assert.equal(normalizeRule({ type: 'hack' }), null);
    assert.equal(normalizeRule({ type: 'natr', scope: { mode: 'list', symbols: [] } }), null, 'список без монет');
    assert.equal(normalizeRule({ type: 'price_cross', params: { price: 100 }, scope: { symbols: ['BTCUSDT', 'ETHUSDT'] } }), null, 'перетин — одна монета');
    assert.equal(normalizeRule({ type: 'price_cross', params: {}, scope: { symbols: ['BTCUSDT'] } }), null, 'без ціни');
    const r = normalizeRule({ type: 'price_change', name: '<b>x</b>', params: { pct: 999, period: 'nope', dir: 'up' }, scope: { mode: 'list', symbols: ['ETHUSDT', 'ETHUSDT', 'bad', 'eth'] }, cooldownMin: 0 });
    assert.equal(r.name, 'bx/b');
    assert.deepEqual(r.params, { pct: 100, period: '15m', dir: 'up' });
    assert.deepEqual(r.scope.symbols, ['ETHUSDT']);
    assert.equal(r.cooldownMin, 1);
    assert.equal(r.telegram, true);
    const l = normalizeRule({ type: 'listing', scope: { mode: 'list', symbols: ['BTCUSDT'] } });
    assert.deepEqual(l.scope, { mode: 'all', symbols: [] });
    const many = Array.from({ length: 60 }, (_, i) => `C${i}USDT`);
    assert.equal(normalizeRule({ type: 'funding', scope: { symbols: many } }).scope.symbols.length, LIMITS.symbolsPerRule);
});

test('ruleSymbols: список, усі (з обмеженням для дорогих даних), усі крім', () => {
    const uni = Array.from({ length: 100 }, (_, i) => `C${i}USDT`);
    assert.deepEqual(ruleSymbols(normalizeRule({ type: 'natr', scope: { symbols: ['C5USDT'] } }), uni), ['C5USDT']);
    assert.equal(ruleSymbols(normalizeRule({ type: 'natr', scope: { mode: 'all' } }), uni).length, LIMITS.allKlines);
    assert.equal(ruleSymbols(normalizeRule({ type: 'density', scope: { mode: 'all' } }), uni).length, LIMITS.allBooks);
    assert.equal(ruleSymbols(normalizeRule({ type: 'funding', scope: { mode: 'all' } }), uni).length, 100);
    const ex = ruleSymbols(normalizeRule({ type: 'funding', scope: { mode: 'except', symbols: ['C0USDT'] } }), uni);
    assert.equal(ex.length, 99); assert.ok(!ex.includes('C0USDT'));
});

test('evaluate: перетин ціни спрацьовує один раз і вимикає правило', () => {
    const rule = normalizeRule({ type: 'price_cross', params: { price: 100, dir: 'any' }, scope: { symbols: ['BTCUSDT'] } });
    let r = evaluate(rule, { prices: { BTCUSDT: 99 }, now: NOW }, {}, ['BTCUSDT']);
    assert.equal(r.hits.length, 0, 'перший запуск лише запамʼятовує ціну');
    r = evaluate(rule, { prices: { BTCUSDT: 101 }, now: NOW + 60e3 }, r.state, ['BTCUSDT']);
    assert.equal(r.hits.length, 1); assert.match(r.hits[0].text, /вгору/); assert.equal(r.deactivate, true);
    const down = normalizeRule({ type: 'price_cross', params: { price: 100, dir: 'down' }, scope: { symbols: ['BTCUSDT'] } });
    assert.equal(evaluate(down, { prices: { BTCUSDT: 101 }, now: NOW }, { last: { BTCUSDT: 99 } }, ['BTCUSDT']).hits.length, 0, 'вгору не цікавить');
});

const H = 3600e3;
const trend = (o = {}, symbols = ['BTCUSDT']) => normalizeRule({ type: 'trend_cross', params: { t1: NOW - 2 * H, p1: 90, t2: NOW - H, p2: 95, dir: 'any', ...o }, scope: { symbols } });

test('normalizeRule: трендова лінія — дві різні точки з додатною ціною й одна монета', () => {
    assert.deepEqual(trend({ t1: NOW - H, p1: 95, t2: NOW - 2 * H, p2: 90 }).params, { t1: NOW - 2 * H, p1: 90, t2: NOW - H, p2: 95, dir: 'any' }, 'раніша точка — перша');
    for (const bad of [{ t2: NOW - 2 * H }, { p1: 0 }, { p2: undefined }, { t1: 'x' }]) assert.equal(trend(bad), null, JSON.stringify(bad));
    assert.equal(trend({}, ['BTCUSDT', 'ETHUSDT']), null);
    assert.equal(normalizeRule({ type: 'trend_cross', params: { t1: 1e12, p1: 1, t2: 2e12, p2: 2 }, scope: { mode: 'all' } }), null);
});

test('evaluate: трендова лінія рухається з часом — перетин ловиться і при нерухомій ціні, спрацьовує раз', () => {
    const ev = (rule, price, now, st) => evaluate(rule, { prices: { BTCUSDT: price }, now }, st, ['BTCUSDT']);
    let r = ev(trend(), 101, NOW, {});                          // лінія 100
    assert.equal(r.hits.length, 0, 'перший запуск лише запамʼятовує бік');
    assert.equal(ev(trend(), 101, NOW + 60e3, r.state).hits.length, 0);
    const down = ev(trend(), 101, NOW + H, r.state);            // лінія 105, ціна та сама
    assert.equal(down.hits.length, 1); assert.match(down.hits[0].text, /вниз: зараз 101\.00, лінія 105\.00/); assert.equal(down.deactivate, true);
    assert.equal(ev(trend({ dir: 'up' }), 101, NOW + H, r.state).hits.length, 0);
    r = ev(trend({ dir: 'up' }), 99, NOW, {});
    assert.match(ev(trend({ dir: 'up' }), 101, NOW + 60e3, r.state).hits[0].text, /вгору/);
    const falling = trend({ p1: 95, p2: 1 });                   // лінія вже нижче нуля — не лінія ціни
    assert.equal(ev(falling, 5, NOW + H, { last: { BTCUSDT: -3 } }).hits.length, 0);
});

test('evaluate: пороги метрик, напрям і затримка між повтореннями', () => {
    const rows = { A: { chg15: 4, spike: 5, natr5: 2, corrBtc: 10, funding: 0.0012 }, B: { chg15: -4, spike: 1, natr5: 0.2, corrBtc: 90, funding: 0.0001 } };
    const ev = (o, syms = ['A', 'B'], st = {}, now = NOW) => evaluate(normalizeRule({ scope: { symbols: ['AUSDT'] }, ...o }), { rows, now }, st, syms);
    assert.deepEqual(ev({ type: 'price_change', params: { pct: 3 } }).hits.map(h => h.symbol), ['A', 'B']);
    assert.deepEqual(ev({ type: 'price_change', params: { pct: 3, dir: 'down' } }).hits.map(h => h.symbol), ['B']);
    assert.deepEqual(ev({ type: 'volume_spike', params: { mult: 3 } }).hits.map(h => h.symbol), ['A']);
    assert.deepEqual(ev({ type: 'natr', params: { natr: 1 } }).hits.map(h => h.symbol), ['A']);
    assert.deepEqual(ev({ type: 'corr', params: { max: 20 } }).hits.map(h => h.symbol), ['A']);
    assert.deepEqual(ev({ type: 'funding', params: { rate: 0.1 } }).hits.map(h => h.symbol), ['A']);
    const first = ev({ type: 'natr', params: { natr: 1 }, cooldownMin: 15 });
    assert.equal(ev({ type: 'natr', params: { natr: 1 }, cooldownMin: 15 }, ['A', 'B'], first.state, NOW + 10 * 60e3).hits.length, 0, 'ще затримка');
    assert.equal(ev({ type: 'natr', params: { natr: 1 }, cooldownMin: 15 }, ['A', 'B'], first.state, NOW + 16 * 60e3).hits.length, 1);
});

test('evaluate: плотність, відкритий інтерес, лістинги', () => {
    const dens = normalizeRule({ type: 'density', params: { usd: 500000, dist: 2 }, scope: { symbols: ['XUSDT'] } });
    const books = { XUSDT: [{ side: 'bid', price: 9.8, usd: 800000, distPct: 1.5 }, { side: 'ask', price: 11, usd: 900000, distPct: 9 }] };
    const h = evaluate(dens, { books, now: NOW }, {}, ['XUSDT']).hits;
    assert.equal(h.length, 1); assert.match(h[0].text, /\$800K.*покупці/);
    const oiRule = normalizeRule({ type: 'oi_change', params: { pct: 5, period: '1h' }, scope: { symbols: ['XUSDT'] } });
    const pts = Array.from({ length: 13 }, (_, i) => ({ time: NOW - (12 - i) * 5 * 60e3, value: 1000 + (i === 12 ? 100 : 0) }));
    assert.match(evaluate(oiRule, { oi: { XUSDT: pts }, now: NOW }, {}, ['XUSDT']).hits[0].text, /\+10\.00% за 1h/);
    assert.equal(evaluate(oiRule, { oi: { XUSDT: pts.slice(-3) }, now: NOW }, {}, ['XUSDT']).hits.length, 0, 'замало історії');
    assert.deepEqual(diffListings([], ['A']), [], 'перший запуск лише запамʼятовує');
    assert.deepEqual(diffListings(['A', 'B'], ['A', 'B', 'C']), ['C']);
    const lst = normalizeRule({ type: 'listing' });
    assert.equal(evaluate(lst, { newListings: ['NEWUSDT'], now: NOW }, {}, []).hits[0].symbol, 'NEWUSDT');
    assert.match(telegramText(lst, { symbol: 'NEWUSDT', text: 'x' }, 'bybit'), /NEW\/USDT · Bybit/);
});

test('ринкові парсери Bybit і Binance', () => {
    const t = parseBybitTickers({ list: [{ symbol: 'ETHUSDT', lastPrice: '3000', price24hPcnt: '0.02', turnover24h: '5e8', fundingRate: '0.0001' },
        { symbol: 'BTCUSDT', lastPrice: '90000', price24hPcnt: '-0.01', turnover24h: '9e8', fundingRate: '0.0002' }, { symbol: 'BTCPERP', lastPrice: '1' }] });
    assert.deepEqual(t.map(x => x.symbol), ['BTCUSDT', 'ETHUSDT']); assert.equal(t[1].chg24, 2);
    const b = parseBinanceTickers([{ symbol: 'XUSDT', lastPrice: '1', priceChangePercent: '3', quoteVolume: '10' }, { symbol: 'YUSDT', lastPrice: '1' }], [{ symbol: 'XUSDT', lastFundingRate: '0.001' }]);
    assert.deepEqual(b.map(x => [x.symbol, x.funding]), [['XUSDT', 0.001]]);
    assert.deepEqual(parseBybitOi({ list: [{ timestamp: '2', openInterest: '5' }, { timestamp: '1', openInterest: '4' }] }).map(x => x.time), [1, 2]);
    assert.deepEqual(parseBinanceOi([{ timestamp: 1, sumOpenInterest: '7' }]), [{ time: 1, value: 7 }]);
    assert.deepEqual(bybitBook({ b: [['1', '2']], a: [['3', '4']], ts: 5 }), { bids: [['1', '2']], asks: [['3', '4']], T: 5 });
});

test('loadUniverse: Bybit недоступний — береться Binance; обидва — помилка', async () => {
    const bin = [...Array(25)].map((_, i) => ({ symbol: `C${i}USDT`, lastPrice: '1', quoteVolume: String(i) }));
    const prem = bin.map(x => ({ symbol: x.symbol, lastFundingRate: '0' }));
    const u = await loadUniverse(async url => { if (url.includes('bybit')) throw new Error('HTTP 403'); return url.includes('premiumIndex') ? prem : bin; });
    assert.equal(u.exchange, 'binance'); assert.equal(u.tickers[0].symbol, 'C24USDT');
    await assert.rejects(loadUniverse(async () => { throw new Error('HTTP 451'); }), /ринок недоступний/);
});

// Світ для одного запуску: Bybit з 30 монетами, свічки зі сплеском обсягу в кінці, база в памʼяті
function world({ rules = [], tg = { token: '123456:' + 'a'.repeat(35), chat_id: '42' }, tests = [], state = {}, tgFail = false } = {}) {
    const syms = ['BTCUSDT', 'ETHUSDT', ...Array.from({ length: 28 }, (_, i) => `C${i}USDT`)];
    const db = { rules: rules.map((r, i) => ({ id: i + 1, user_id: 'u1', telegram: true, cooldown_min: 15, state: {}, active: true, params: {}, scope: {}, ...r })), events: [], state: { ...state }, tg: [], sent: [], tgLog: [] };
    const kl = () => ({ retCode: 0, result: { list: Array.from({ length: 130 }, (_, i) => [String(NOW - (129 - i) * 60e3), '100', '101', '99', String(100 + i * 0.05), '10', String(i >= 125 ? 9000 : 1000)]).reverse() } });
    const deps = {
        AlertRules, Metrics, Density, RowExtras, now: () => NOW,
        fetchJson: async url => {
            if (url.includes('/tickers')) return { retCode: 0, result: { list: syms.map((s, i) => ({ symbol: s, lastPrice: '100', price24hPcnt: '0.01', turnover24h: String(1e9 - i), fundingRate: s === 'ETHUSDT' ? '0.002' : '0.0001' })) } };
            if (url.includes('/kline')) return kl();
            if (url.includes('/orderbook')) return { retCode: 0, result: { b: [['99.9', '1'], ['99', '50000'], ...Array.from({ length: 20 }, (_, i) => [String(98 - i * 0.1), '1'])], a: Array.from({ length: 20 }, (_, i) => [String(100.1 + i * 0.1), '1']), ts: NOW } };
            if (url.includes('/open-interest')) return { retCode: 0, result: { list: [] } };
            throw new Error('unexpected ' + url);
        },
        listRules: async () => db.rules.filter(r => r.active),
        pendingTests: async () => tests,
        saveRule: async (id, patch) => Object.assign(db.rules.find(r => r.id === id), patch),
        insertEvents: async rows => db.events.push(...rows),
        getState: async k => db.state[k] ?? null,
        setState: async (k, v) => { db.state[k] = v; },
        tgFor: async () => tg,
        tgResult: async (uid, ok, err, wasTest) => db.tgLog.push({ uid, ok, err, wasTest }),
        sendTelegram: async (token, chat, text) => { if (tgFail) throw new Error('Telegram 401: Unauthorized'); db.sent.push({ token, chat, text }); }
    };
    return { db, deps, syms };
}

test('runAlerts: без правил і тестів — нічого не робить і не ходить у мережу', async () => {
    const w = world(); let calls = 0;
    const r = await runAlerts({ ...w.deps, fetchJson: async () => { calls++; return {}; } });
    assert.equal(calls, 0); assert.equal(r.hits, 0);
});

test('runAlerts: спрацювання пишуться в події, ідуть одним повідомленням у Telegram, стан зберігається', async () => {
    const w = world({ rules: [
        { name: 'Фандинг', type: 'funding', params: { rate: 0.1 }, scope: { mode: 'all' } },
        { name: 'Сплеск', type: 'volume_spike', params: { mult: 3 }, scope: { mode: 'list', symbols: ['ETHUSDT'] } },
        { name: 'Стіна', type: 'density', params: { usd: 1000000, dist: 2 }, scope: { mode: 'list', symbols: ['ETHUSDT'] }, telegram: false }
    ] });
    const r = await runAlerts(w.deps);
    assert.equal(r.hits, 3, JSON.stringify(r));
    assert.deepEqual(w.db.events.map(e => [e.rule_name, e.symbol]), [['Фандинг', 'ETHUSDT'], ['Сплеск', 'ETHUSDT'], ['Стіна', 'ETHUSDT']]);
    assert.equal(w.db.sent.length, 1, 'одне повідомлення на користувача');
    assert.match(w.db.sent[0].text, /Фандинг[\s\S]*Сплеск/); assert.doesNotMatch(w.db.sent[0].text, /Стіна/, 'правило без Telegram');
    assert.ok(w.db.rules[0].state.fired.ETHUSDT && w.db.rules[0].last_fired_at);
    const again = await runAlerts(w.deps);
    assert.equal(again.hits, 0, 'затримка між повтореннями');
});

test('runAlerts: трендова лінія — бік ціни зберігається без спрацювання, після перетину правило вимикається', async () => {
    const line = p => ({ name: 'Лінія', type: 'trend_cross', params: { t1: NOW - 7200e3, p1: p, t2: NOW - 3600e3, p2: p, dir: 'any' }, scope: { mode: 'list', symbols: ['ETHUSDT'] } });
    const w = world({ rules: [line(110)] });                   // ціна 100
    assert.equal((await runAlerts(w.deps)).hits, 0);
    assert.equal(w.db.rules[0].state.last.ETHUSDT, -10, 'бік запамʼятовано для наступного запуску');
    w.db.rules[0].params = line(90).params;
    assert.equal((await runAlerts(w.deps)).hits, 1);
    assert.equal(w.db.rules[0].active, false);
});

const Formations = createRequire(import.meta.url)('../js/formations/formations.js');
const sig = (o = {}) => ({ id: 'a1', symbol: 'ETHUSDT', type: 'double', side: 'long', style: 'long', t: NOW - 16 * 60e3, entry: 100, stop: 98, take: 104, ...o });
const formRule = (params = {}, scope = { mode: 'all' }, more = {}) => ({ name: 'Форма', type: 'formation', params, scope, ...more });

test('формації: назви й таймфрейми ті самі, що у formations.js; типово 15m', () => {
    assert.deepEqual(AlertRules.FORMS, Formations.NAMES);
    assert.deepEqual(AlertRules.FORM_TF, Object.fromEntries(Object.entries(Formations.STYLES).map(([k, v]) => [k, v.tf])));
    assert.deepEqual(normalizeRule(formRule({ form: 'hack', style: 'x', side: 'y' })).params, { form: 'any', style: 'long', side: 'any' });
    assert.equal(normalizeRule(formRule({}, { mode: 'list', symbols: [] })), null, 'список без монет');
});

test('runAlerts: формація сповіщає один раз, перший запуск мовчить, біржа не потрібна', async () => {
    const w = world({ rules: [formRule()] }); let forms = [sig()], calls = 0, now = NOW, since = 0;
    const deps = { ...w.deps, now: () => now, fetchJson: async () => { calls++; throw new Error('HTTP 451'); }, recentForms: async s => { since = s; return forms; } };
    assert.equal((await runAlerts(deps)).hits, 0, 'наявні сигнали лише запамʼятовуються');
    assert.equal(since, NOW - AlertRules.FORM_MAX_AGE);
    forms = [sig(), sig({ id: 'b', symbol: 'SOLUSDT', side: 'short', t: NOW - 15 * 60e3 })]; now += 60e3;
    assert.equal((await runAlerts(deps)).hits, 1);
    assert.equal(w.db.events[0].text, 'SHORT · Подвійна вершина / дно · 15m: вхід 100.00, стоп 98.0000, тейк 104.00');
    assert.match(w.db.sent[0].text, /SOL\/USDT · Bybit/);
    now += 16 * 60e3;                                        // затримка минула, але сигнал той самий
    assert.equal((await runAlerts(deps)).hits, 0);
    assert.equal(calls, 0);
    forms = []; now += 60e3; await runAlerts(deps);
    assert.deepEqual(w.db.rules[0].state, { last: {}, fired: {}, seen: [] }, 'стан не росте');
});

test('evaluate: формації — фільтр типу, таймфрейму, боку, монет і віку', () => {
    const n = (params, scope, s) => evaluate(normalizeRule(formRule(params, scope)), { forms: [sig(s)], now: NOW }, { seen: [] }, []).hits.length;
    const ALL = { mode: 'all' };
    assert.equal(n({}, ALL), 1);
    assert.equal(n({ form: 'pin' }, ALL), 0); assert.equal(n({ form: 'double' }, ALL), 1);
    assert.equal(n({ style: 'mid' }, ALL), 0); assert.equal(n({ style: 'any' }, ALL, { style: 'scalp' }), 1); assert.equal(n({}, ALL, { style: 'scalp' }), 0);
    assert.equal(n({ side: 'short' }, ALL), 0); assert.equal(n({ side: 'long' }, ALL), 1);
    assert.equal(n({}, { mode: 'list', symbols: ['BTCUSDT'] }), 0); assert.equal(n({}, { mode: 'list', symbols: ['ETHUSDT'] }), 1);
    assert.equal(n({}, { mode: 'except', symbols: ['ETHUSDT'] }), 0); assert.equal(n({}, { mode: 'except', symbols: ['BTCUSDT'] }), 1);
    assert.equal(n({}, ALL, { t: NOW - AlertRules.FORM_MAX_AGE }), 0);
});

test('runAlerts: збій читання формацій не заважає іншим правилам і не стирає стан', async () => {
    const w = world({ rules: [formRule({}, { mode: 'all' }, { state: { seen: ['a1'] } }), { name: 'Фандинг', type: 'funding', params: { rate: 0.1 }, scope: { mode: 'all' } }] });
    const r = await runAlerts({ ...w.deps, recentForms: async () => { throw new Error('база'); } });
    assert.equal(r.hits, 1); assert.match(r.errors.join(), /формації: база/); assert.deepEqual(w.db.rules[0].state, { seen: ['a1'] });
    const ok = await runAlerts({ ...w.deps, fetchJson: async () => { throw new Error('HTTP 451'); }, recentForms: async () => [sig(), sig({ id: 'n', symbol: 'BTCUSDT' })] });
    assert.equal(ok.hits, 1, 'біржа недоступна, а формації працюють');
    // решта правил на запасному Binance, а сигнали формацій завжди з Bybit
    const m = world({ rules: [formRule({}, { mode: 'all' }, { state: { seen: [] } }), { name: 'Фандинг', type: 'funding', params: { rate: 0.1 }, scope: { mode: 'all' } }] });
    const bin = [...Array(25)].map((_, i) => ({ symbol: `C${i}USDT`, lastPrice: '1', quoteVolume: String(100 - i) }));
    await runAlerts({ ...m.deps, recentForms: async () => [sig()], fetchJson: async u => { if (u.includes('bybit')) throw new Error('HTTP 403'); return u.includes('premiumIndex') ? bin.map((x, i) => ({ symbol: x.symbol, lastFundingRate: i ? '0' : '0.002' })) : bin; } });
    assert.match(m.db.sent[0].text, /C0\/USDT · Binance Futures/); assert.match(m.db.sent[0].text, /ETH\/USDT · Bybit/);
});

test('типи алертів: перелік у базі (остання міграція) збігається з AlertRules.TYPES', () => {
    const dir = path.join(ROOT, 'supabase/migrations');
    const last = fs.readdirSync(dir).sort().map(f => fs.readFileSync(path.join(dir, f), 'utf8')).filter(q => /check \(type in \([^)]*'price_cross'/.test(q)).pop();
    const list = last.match(/check \(type in \(([^)]*'price_cross'[^)]*)\)/)[1].match(/\w+/g);
    assert.deepEqual(list.sort(), Object.keys(AlertRules.TYPES).sort());
});

test('runAlerts: правило на всі монети обмежене за кількістю спрацювань за запуск', async () => {
    const w = world({ rules: [{ name: 'Все', type: 'funding', params: { rate: 0.001 }, scope: { mode: 'all' } }] });
    await runAlerts(w.deps);
    assert.equal(w.db.events.length, MAX_HITS_PER_RULE);
});

test('runAlerts: лістинги — перший запуск запамʼятовує, новий символ сповіщає, обвал списку ігнорується', async () => {
    const w = world({ rules: [{ name: 'Лістинг', type: 'listing' }] });
    await runAlerts(w.deps);
    assert.equal(w.db.events.length, 0); assert.equal(w.db.state['symbols:bybit'].length, 30);
    w.db.state['symbols:bybit'] = w.db.state['symbols:bybit'].filter(s => s !== 'C27USDT');
    await runAlerts(w.deps);
    assert.deepEqual(w.db.events.map(e => e.symbol), ['C27USDT']);
    w.db.state['symbols:bybit'] = [...w.syms, ...Array.from({ length: 20 }, (_, i) => `OLD${i}USDT`)];
    await runAlerts(w.deps);
    assert.equal(w.db.events.length, 1, 'список скоротився з 50 до 30 — це збій, а не лістинги');
});

test('runAlerts: тест Telegram і помилка доставки записується без токена', async () => {
    const w = world({ tests: ['u2'] });
    await runAlerts(w.deps);
    assert.match(w.db.sent[0].text, /Telegram підключено/);
    assert.deepEqual(w.db.tgLog, [{ uid: 'u2', ok: true, err: null, wasTest: true }]);
    const f = world({ tests: ['u2'], tgFail: true });
    await runAlerts(f.deps);
    assert.equal(f.db.tgLog[0].ok, false); assert.doesNotMatch(f.db.tgLog[0].err, /aaaa/);
});

test('runAlerts: ринок недоступний — помилка у звіті, правила не змінюються', async () => {
    const w = world({ rules: [{ name: 'N', type: 'natr', params: { natr: 1 }, scope: { mode: 'all' } }] });
    const r = await runAlerts({ ...w.deps, fetchJson: async () => { throw new Error('HTTP 403'); } });
    assert.match(r.errors[0], /ринок недоступний/); assert.equal(w.db.events.length, 0); assert.deepEqual(w.db.rules[0].state, {});
});

test('messageFor: довгий список обрізається під ліміт Telegram', () => {
    const t = messageFor(Array.from({ length: 200 }, (_, i) => `рядок ${i} ${'x'.repeat(40)}`));
    assert.ok(t.length < 4000); assert.ok(t.endsWith('…'));
});

test('функція alerts: спільні модулі — точні копії, міграції без змін чужих файлів і з правильними правами', () => {
    const same = (a, b) => assert.equal(fs.readFileSync(path.join(ROOT, a), 'utf8'), fs.readFileSync(path.join(ROOT, b), 'utf8'), `${b} ≠ ${a}`);
    for (const [d, f] of [['alerts', 'alert-rules.js'], ['shell', 'metrics.js'], ['density', 'density.js'], ['shell', 'row-extras.js']]) same(`js/${d}/${f}`, `supabase/functions/alerts/${f}`);
    const sql = fs.readFileSync(path.join(ROOT, 'supabase/migrations/20261216220000_alerts.sql'), 'utf8');
    assert.match(sql, /alert_tg_save[\s\S]*mfa_strict/, 'токен Telegram — лише з 2FA');
    assert.match(sql, /grant execute on function public\.alert_due\(\), public\.alert_tg_for\(uuid\), public\.alert_cron_ok\(text\) to service_role/);
    const toUsers = sql.match(/grant execute on function ([^;]*) to authenticated;/)[1];
    assert.doesNotMatch(toUsers, /alert_tg_for|alert_due|alert_cron_ok/, 'токени й чужі правила не видно браузеру');
    for (const t of ['alert_rules', 'alert_events', 'alert_telegram', 'alert_market_state']) assert.match(sql, new RegExp(`alter table public\\.${t} enable row level security`));
    const sched = fs.readFileSync(path.join(ROOT, 'supabase/migrations/20261216220100_alerts_schedule.sql'), 'utf8');
    assert.match(sched, /functions\/v1\/alerts/); assert.match(sched, /scope_alerts_cron/);
    const idx = fs.readFileSync(path.join(ROOT, 'supabase/functions/alerts/index.ts'), 'utf8');
    assert.doesNotMatch(idx.replace(/\.order\("(t|id)"/g, ''), /api-demo|testnet|order|x-bot-secret/i, 'алерти нічого не торгують');       // .order("t") — сортування рядків бази
});
