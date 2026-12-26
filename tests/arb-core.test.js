// Тести арбітражу на суму (arb-core.js): node --test tests/
const { test } = require('node:test');
const assert = require('node:assert/strict');
const A = require('../js/compare/arb-core.js');
const near = (a, b, e = 1e-6) => assert.ok(Math.abs(a - b) < e, `${a} ≈ ${b}`);
const book = (bid, ask, q = 100) => ({ bids: [[bid, q], [bid - 1, q]], asks: [[ask, q], [ask + 1, q]] });

test('walk: average price over several levels, and an honest flag when the book is too thin', () => {
    const r = A.walk([[100, 1], [110, 10]], 210);
    near(r.avg, 210 / 2); assert.equal(r.full, true);
    const t = A.walk([[100, 1]], 500);
    assert.equal(t.full, false); near(t.filled, 100);
    assert.equal(A.walk([], 100).avg, null);
});

test('plan: buys on asks, sells on bids, subtracts four market fees', () => {
    const p = A.plan({ books: { binance: book(99.9, 100), okx: book(101, 101.1) }, usd: 1000, fees: { binance: 0.05, okx: 0.1 }, funding: { binance: 0.0001, okx: 0.0003 } });
    const b = p.routes[0];
    assert.deepEqual([b.buy, b.sell], ['binance', 'okx']);
    near(b.gross, 1); near(b.fees, 0.3); near(b.net, 0.7); near(b.netUsd, 7); near(b.funding, 0.02);
    assert.ok(p.routes[1].net < 0);                                 // зворотний напрямок завжди гірший
});

test('plan: a bigger amount eats deeper levels and the profit shrinks; thin routes go last', () => {
    const books = { a: book(99, 100, 5), b: book(102, 103, 5) }, fees = { a: 0, b: 0 };
    const small = A.plan({ books, usd: 100, fees }).routes[0], big = A.plan({ books, usd: 900, fees }).routes[0];
    assert.ok(big.net < small.net && big.full);
    assert.equal(A.plan({ books, usd: 1e6, fees }).routes[0].full, false);
});

test('plan: an exchange with a wildly different price is another coin, not a profit', () => {
    const p = A.plan({ books: { binance: book(100, 100.1), okx: book(100, 100.1), gate: book(200, 200.1) }, usd: 100 });
    assert.equal(p.legs.find(l => l.ex === 'gate').odd, true);
    assert.ok(p.routes.every(r => r.buy !== 'gate' && r.sell !== 'gate'));
    assert.equal(A.plan({ books: {}, usd: 100 }).routes.length, 0);
});

test('fees: broken values fall back to defaults, zero is allowed', () => {
    const f = A.normalizeFees({ okx: 0, gate: -1, bybit: 'x', bitget: 5, aster: '' });
    assert.equal(f.okx, 0); assert.equal(f.gate, 0.05); assert.equal(f.bybit, 0.055); assert.equal(f.bitget, 0.06); assert.equal(f.aster, A.FEES.aster);
});
