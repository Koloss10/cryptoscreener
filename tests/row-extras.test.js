// Тести додаткових метрик рядка (row-extras.js): node --test tests/
const { test } = require('node:test');
const assert = require('node:assert/strict');
const X = require('../js/shell/row-extras.js');
const Metrics = require('../js/shell/metrics.js');

const series = (n, f, extra = {}) => Array.from({ length: n }, (_, i) => ({ time: i * 60000, open: f(i), high: f(i), low: f(i), close: f(i), vol: 1, quote: 10, ...extra }));

test('tradeCount sums trades for the window and gives null without trade data (Bybit)', () => {
    assert.equal(X.tradeCount(series(70, () => 1, { trades: 5 }), 60), 300);
    assert.equal(X.tradeCount(series(70, () => 1), 60), null);
    assert.equal(X.tradeCount(series(10, () => 1, { trades: 5 }), 60), null);
});

test('correlation: +100 for the same move, −100 for the mirror, null for too little data or a flat line', () => {
    const a = series(40, i => 100 + Math.sin(i));
    const mirror = series(40, i => 100 - Math.sin(i));
    assert.ok(X.correlation(a, a) > 99.9);
    assert.ok(X.correlation(a, mirror) < -99);
    assert.equal(X.correlation(series(5, i => i + 1), series(5, i => i + 1)), null);
    assert.equal(X.correlation(a, series(40, () => 100)), null);
    // свічки зіставляються за часом: зсунутий ряд не корелює «випадково»
    const shifted = a.map(c => ({ ...c, time: c.time + 30000 }));
    assert.equal(X.correlation(a, shifted), null);
});

test('extendRows adds short volumes, trades, 24h range and correlation with BTC', () => {
    const btc = series(120, i => 100 + Math.sin(i / 3), { trades: 2 });
    const eth = series(120, i => 50 + Math.sin(i / 3) / 2, { trades: 3 });
    const candles = { BTCUSDT: btc, ETHUSDT: eth };
    const tickers = { ETHUSDT: { highPrice: '51', lowPrice: '49' } };
    const rows = X.extendRows([{ symbol: 'BTCUSDT' }, { symbol: 'ETHUSDT' }], s => candles[s], s => tickers[s], Metrics.aggregate);
    assert.equal(rows[0].corrBtc, 100);
    assert.ok(rows[1].corrBtc > 90);
    assert.equal(rows[1].vol5, 50); assert.equal(rows[1].vol15, 150);
    assert.equal(rows[1].trades1h, 180);
    assert.equal(rows[1].high24, 51); assert.equal(rows[1].low24, 49);
    assert.equal(rows[0].high24, null);
    // без BTC у потоці кореляції немає
    const noBtc = X.extendRows([{ symbol: 'ETHUSDT' }], s => (s === 'ETHUSDT' ? eth : undefined), () => ({}), Metrics.aggregate);
    assert.equal(noBtc[0].corrBtc, null);
});

test('extendRows: changes for 1m, 30m and 4h, trades for 5 and 15 minutes; too little history gives null', () => {
    const cs = series(241, i => 100 + i, { trades: 2 });
    const [r] = X.extendRows([{ symbol: 'ETHUSDT' }], () => cs, () => ({}), Metrics.aggregate);
    const pct = from => (340 / from - 1) * 100;
    assert.ok(Math.abs(r.chg1 - pct(339)) < 1e-9); assert.ok(Math.abs(r.chg30 - pct(310)) < 1e-9); assert.ok(Math.abs(r.chg240 - pct(100)) < 1e-9);
    assert.equal(r.trades5, 10); assert.equal(r.trades15, 30);
    const [short] = X.extendRows([{ symbol: 'ETHUSDT' }], () => cs.slice(0, 240), () => ({}), Metrics.aggregate);
    assert.equal(short.chg240, null);
});

test('extendRows: NATR 1m, RSI 5m, place in the 24h range and difference with BTC; unknown inputs give null', () => {
    const I = require('../js/charts/indicators-core.js');
    const btc = series(200, i => 100 + i * 0.1), eth = series(200, i => 50 + i * 0.1);
    const extra = X.pageExtra({ Metrics, IndicatorsCore: I });
    const go = (t, e = extra, b = btc) => X.extendRows([{ symbol: 'ETHUSDT' }], s => (s === 'BTCUSDT' ? b : eth), () => t, Metrics.aggregate, e)[0];
    const last = eth[199].close, r = go({ highPrice: String(last + 1), lowPrice: String(last - 3) });
    assert.equal(Math.round(r.pos24), 75);
    assert.equal(r.rsi5, 100);                                               // лише зростання
    assert.ok(Math.abs(r.natr1 - Metrics.natr(eth, 14)) < 1e-9);
    const ch = c => (c[199].close / c[139].close - 1) * 100;
    assert.ok(r.vsBtc > 0); assert.ok(Math.abs(r.vsBtc - (ch(eth) - ch(btc))) < 1e-9);
    const n = go({}, {}, null);
    assert.deepEqual([n.pos24, n.rsi5, n.natr1, n.vsBtc], [null, null, null, null]);
    assert.equal(X.rangePosition(12, 5, 10), 100); assert.equal(X.rangePosition(7, 10, 10), null);
});

test('extendRows: distance to the nearest level and order-book wall; null without a source or prices', () => {
    const cs = series(30, () => 100), run = extra => X.extendRows([{ symbol: 'ETHUSDT' }], () => cs, () => ({}), Metrics.aggregate, extra)[0];
    const r = run({ levels: () => [{ price: 97 }, { price: 102 }], walls: s => (s === 'ETHUSDT' ? [{ price: 99.5 }] : []) });
    assert.ok(Math.abs(r.levelDist - 2) < 1e-9); assert.ok(Math.abs(r.wallDist - 0.5) < 1e-9);
    assert.deepEqual([run({}).levelDist, run({}).wallDist], [null, null]);
    assert.deepEqual([run({ levels: () => [], walls: () => [] }).levelDist, run({ levels: () => [], walls: () => [] }).wallDist], [null, null]);
});
