'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const K = require('../js/coins/my-trades-core.js');

const T = Date.UTC(2026, 11, 26), iso = m => new Date(T + m * 60e3).toISOString();
const row = o => ({ symbol: 'BTCUSDT', side: 'long', status: 'closed', entry: '100', exit: '110', pnl: '2.5', sl: '95', tp: '120', created_at: iso(0), opened_at: iso(1), closed_at: iso(9), ...o });

test('закрита угода: вхід, вихід і результат, без рівнів', () => {
    assert.deepEqual(K.marks([row()], 'BTCUSDT'), [{ long: true, open: false, entry: { t: T + 60e3, p: 100 }, exit: { t: T + 540e3, p: 110 }, pnl: 2.5, sl: null, tp: null }]);
});
test('відкрита угода має стоп і тейк, а виходу не має', () => {
    const [m] = K.marks([row({ status: 'open', side: 'short', exit: null, pnl: null, closed_at: null })], 'BTCUSDT');
    assert.deepEqual([m.long, m.open, m.exit, m.sl, m.tp], [false, true, null, 95, 120]);
});
test('невідомий результат лишається невідомим, а не нулем', () => {
    const [m] = K.marks([row({ pnl: null, exit: null })], 'BTCUSDT');
    assert.equal(m.pnl, null); assert.equal(m.exit, null);
});
test('інша монета, невдала угода і угода без ціни входу пропускаються; без opened_at — час створення', () => {
    assert.equal(K.marks([row({ symbol: 'ETHUSDT' }), row({ status: 'failed' }), row({ status: 'opening' }), row({ entry: null })], 'BTCUSDT').length, 0);
    assert.equal(K.marks([row({ opened_at: null })], 'BTCUSDT')[0].entry.t, T);
});
test('час угоди потрапляє у свою свічку; поза видимим проміжком — null', () => {
    const c = [0, 5, 10].map(m => ({ time: T + m * 60e3 }));
    assert.equal(K.candleTime(c, T + 4.9 * 60e3), 0); assert.equal(K.candleTime(c, T + 5 * 60e3), 1); assert.equal(K.candleTime(c, T + 14 * 60e3), 2);
    assert.equal(K.candleTime(c, T - 1), null); assert.equal(K.candleTime(c, T + 15 * 60e3), null); assert.equal(K.candleTime([], T), null);
});

test('ручні ордери: лише ця монета, без ціни чи часу позначки немає', () => {
    const r = K.fills([{ symbol: 'BTCUSDT', side: 'buy', price: '100', closing: false, t: '2026-12-30T10:00:00Z' }, { symbol: 'BTCUSDT', side: 'sell', price: 101, closing: true, t: '2026-12-30T11:00:00Z' },
        { symbol: 'ETHUSDT', side: 'buy', price: 1, t: '2026-12-30T10:00:00Z' }, { symbol: 'BTCUSDT', side: 'buy', price: null, t: '2026-12-30T10:00:00Z' }], 'BTCUSDT');
    assert.deepEqual(r.map(x => [x.buy, x.closing, x.p]), [[true, false, 100], [false, true, 101]]);
});
