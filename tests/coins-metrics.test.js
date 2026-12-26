// Тести додаткових метрик «Монет» (coins-metrics.js): node --test tests/
const { test } = require('node:test');
const assert = require('node:assert/strict');
const X = require('../js/coins/coins-metrics.js');
const K = require('../js/coins/coins-core.js');

// 480 хвилин: ціна росте на 0,1 щохвилини; обсяг 100 $, з них 75 $ — ринкові покупки
const mk = (n, step, extra = {}) => Array.from({ length: n }, (_, i) => {
    const o = 100 + i * step;
    return { time: i * 60000, open: o, high: o + Math.abs(step), low: o - Math.abs(step), close: o + step, vol: 1, quote: 100, trades: 4, buy: 75, ...extra };
});
const btc = mk(480, 0.05);
const cs = mk(480, 0.1);
const one = (keys, c = cs, r = {}) => X.extend([{ symbol: 'AUSDT', ...r }], s => (s === 'BTCUSDT' ? btc : c), keys)[0];
const near = (a, b, e = 1e-6) => assert.ok(Math.abs(a - b) < e, `${a} ≈ ${b}`);

test('there are more than 80 metrics, keys are unique and every column has a label and a format', () => {
    assert.ok(K.ALL_COLS.length >= 80, 'усього ' + K.ALL_COLS.length);
    assert.equal(new Set(K.ALL_COLS.map(c => c.key)).size, K.ALL_COLS.length);
    assert.equal(new Set(K.ALL_COLS.map(c => c.label)).size, K.ALL_COLS.length);
    for (const c of K.ALL_COLS) assert.ok(c.label && c.fmt && c.group, c.key);
});

test('taker buys: share and delta in dollars; Bybit candles without them give null', () => {
    const r = one(['buy5', 'delta5', 'delta240']);
    assert.equal(r.buy5, 75); assert.equal(r.delta5, 250); assert.equal(r.delta240, 12000);
    const b = one(['buy5', 'delta60', 'vol30'], mk(480, 0.1, { buy: undefined }));
    assert.equal(b.buy5, null); assert.equal(b.delta60, null); assert.equal(b.vol30, 3000);
});

test('range, distance to extremes and minutes since them', () => {
    const r = one(['rng5', 'toHigh60', 'toLow60', 'pos60', 'sinceHigh60', 'sinceLow60']);
    const last = cs[479].close;
    near(r.toHigh60, (cs[479].high / last - 1) * 100); near(r.toLow60, (last / cs[420].low - 1) * 100);
    assert.equal(r.sinceHigh60, 0); assert.equal(r.sinceLow60, 59);
    assert.ok(r.rng5 > 0 && r.pos60 > 95);
});

test('trend metrics: streak signs, price above averages while it rises', () => {
    assert.equal(X.streak([{ open: 1, close: 2 }, { open: 2, close: 1 }, { open: 2, close: 1 }]), -2);
    assert.equal(X.streak([{ open: 1, close: 1 }]), 0);
    const r = one(['streak5', 'ema20d', 'st5', 'rsi15', 'di5']);
    assert.ok(r.streak5 > 90 && r.ema20d > 0 && r.st5 > 0 && r.di5 > 0); assert.equal(r.rsi15, 100);
});

test('BTC: difference of moves and beta', () => {
    const a = [], b = [];
    let pa = 100, pb = 100;
    for (let i = 0; i < 40; i++) { const m = i % 2 ? 0.01 : -0.008; pb *= 1 + m; pa *= 1 + 2 * m; a.push({ time: i, close: pa }); b.push({ time: i, close: pb }); }
    near(X.beta(a, b), 2, 1e-9);
    assert.equal(X.beta(a.slice(0, 5), b), null);
    assert.ok(one(['vsBtc15']).vsBtc15 > 0);
});

test('short or missing history gives null and never throws, for every metric', () => {
    for (const c of [[], mk(1, 0.1), mk(20, 0), mk(200, -0.1)]) {
        const r = one(X.LIST.map(m => m.key), c, { funding: null });
        for (const m of X.LIST) assert.ok(r[m.key] === null || Number.isFinite(r[m.key]), m.key);
    }
});

test('only chosen columns are calculated; the choice survives storage and never becomes empty', () => {
    const r = one(['vol30']);
    assert.deepEqual(Object.keys(r), ['symbol', 'vol30']);
    assert.deepEqual(K.normalizeState(null).cols, K.DEFAULT_COLS);
    assert.deepEqual(K.normalizeState({ cols: ['beta', 'price', 'evil'] }).cols, ['price', 'beta']);
    assert.equal(K.normalizeState({ cols: ['beta'], sortKey: 'price' }).sortKey, 'symbol');
    assert.deepEqual(K.toggleCol(['price'], 'price', false), ['price']);
    assert.deepEqual(K.toggleCol(['beta'], 'price', true), ['price', 'beta']);
    assert.deepEqual(K.keyAction({ key: 'і', code: 'KeyS' }), { kind: 'shot' });
});
