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
