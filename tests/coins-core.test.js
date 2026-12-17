// Тести ядра вкладки «Монети» (coins-core.js): node --test tests/
const { test } = require('node:test');
const assert = require('node:assert/strict');
const K = require('../js/coins/coins-core.js');

const rows = [
    { symbol: 'BTCUSDT', vol1h: 9e8, chg24: 1, natr5: 0.5, spike: 1 },
    { symbol: 'ETHUSDT', vol1h: 5e8, chg24: -6, natr5: 2.5, spike: 4 },
    { symbol: 'PEPEUSDT', vol1h: null, chg24: 3, natr5: 1, spike: null }
];

test('sortList: by a metric both ways with missing values last, or by name', () => {
    assert.deepEqual(K.sortList(rows, 'vol1h', 'desc').map(r => r.symbol), ['BTCUSDT', 'ETHUSDT', 'PEPEUSDT']);
    assert.deepEqual(K.sortList(rows, 'vol1h', 'asc').map(r => r.symbol), ['ETHUSDT', 'BTCUSDT', 'PEPEUSDT']);
    assert.deepEqual(K.sortList(rows, 'symbol', 'asc').map(r => r.symbol), ['BTCUSDT', 'ETHUSDT', 'PEPEUSDT']);
    assert.deepEqual(K.filterList(rows, 'et').map(r => r.symbol), ['ETHUSDT']);
});

test('nextSym goes round the list; an unknown coin starts at the top', () => {
    assert.equal(K.nextSym(rows, 'BTCUSDT', 1), 'ETHUSDT');
    assert.equal(K.nextSym(rows, 'PEPEUSDT', 1), 'BTCUSDT');
    assert.equal(K.nextSym(rows, 'BTCUSDT', -1), 'PEPEUSDT');
    assert.equal(K.nextSym(rows, 'SOLUSDT', 1), 'BTCUSDT');
    assert.equal(K.nextSym([], 'BTCUSDT', 1), null);
});

test('hot: highlight from a threshold, absolute for price change, millions for volume', () => {
    const t = { chg24: 5, natr5: 2, vol1h: 600 };
    assert.equal(K.hot(rows[1], 'chg24', t), true);      // |−6| ≥ 5
    assert.equal(K.hot(rows[0], 'chg24', t), false);
    assert.equal(K.hot(rows[0], 'vol1h', t), true);      // 900 млн ≥ 600 млн
    assert.equal(K.hot(rows[2], 'vol1h', t), false);     // немає значення
    assert.equal(K.hot(rows[1], 'natr5', {}), false);
    assert.equal(K.hot(rows[1], 'price', { price: 1 }), false);
});

test('open interest: Binance or Bybit address by chart timeframe, values in dollars, oldest first', () => {
    assert.equal(K.oiUrl('binance', 'BTCUSDT', '1m'), 'https://fapi.binance.com/futures/data/openInterestHist?symbol=BTCUSDT&period=5m&limit=200');
    assert.equal(K.oiUrl('bybit', 'ETHUSDT', '4h', 50), 'https://api.bybit.com/v5/market/open-interest?category=linear&symbol=ETHUSDT&intervalTime=4h&limit=50');
    assert.equal(K.oiUrl('binance', 'BTC/USDT', '1h'), null);
    const bn = K.parseOi('binance', [{ timestamp: 2, sumOpenInterestValue: '200' }, { timestamp: 1, sumOpenInterestValue: '100' }]);
    assert.deepEqual(bn, [{ time: 1, value: 100 }, { time: 2, value: 200 }]);
    assert.equal(K.oiChange(bn), 100);
    const bb = K.parseOi('bybit', { retCode: 0, result: { list: [{ timestamp: '5', openInterest: '3' }] } }, 10);
    assert.deepEqual(bb, [{ time: 5, value: 30 }]);
    assert.deepEqual(K.parseOi('bybit', { retCode: 0, result: { list: [{ timestamp: '5', openInterest: '3' }] } }, null), []);
    assert.deepEqual(K.parseOi('binance', { code: -1 }), []);
    assert.equal(K.oiChange(bb), null);
});

test('state and hotkeys', () => {
    const s = K.normalizeState(null);
    assert.equal(s.sym, 'BTCUSDT'); assert.equal(s.tf, '15m'); assert.deepEqual(s.thresholds, { natr5: 2, spike: 3 });
    assert.equal(K.normalizeState({ sym: 'x', tf: '2h', sortKey: 'nope' }).sortKey, 'vol1h');
    assert.deepEqual(K.normalizeState({ thresholds: { natr5: 1, bogus: 4, spike: -1 } }).thresholds, { natr5: 1 });
    assert.deepEqual(K.keyAction({ key: ' ' }), { kind: 'next' });
    assert.deepEqual(K.keyAction({ key: 'ArrowUp' }), { kind: 'prev' });
    assert.deepEqual(K.keyAction({ key: '3', code: 'Digit3', altKey: true }), { kind: 'tf', tf: '15m' });
    assert.equal(K.keyAction({ key: 'ArrowDown', ctrlKey: true }), null);
    assert.equal(K.keyAction({ key: 'a' }), null);
});
