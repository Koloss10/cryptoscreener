// Тести звіту бектесту (js/trade/strat-report.js): node --test tests/
const test = require('node:test');
const assert = require('node:assert/strict');
const R = require('../js/trade/strat-report.js');

const D = R.DAY, T0 = 1000 * D;
// угода монети sym, закрита на день day (дробовий), результат ret %
const tr = (day, ret, sym = 'AAAUSDT') => ({ sym, t: T0 + day * D - 5, tx: T0 + day * D, ret });

test('windows: full windows counted back from the end, idle ones are kept apart from losing ones', () => {
    const w = R.windows([tr(3.5, 1), tr(9.5, 2), tr(10.5, -1)], T0, T0 + 17 * D, 7);
    assert.equal(w.list.length, 2); assert.equal(w.skipped, 3);
    assert.deepEqual(w.list.map(x => (x.from - T0) / D), [3, 10]);
    assert.deepEqual(w.list.map(x => x.n), [2, 1]);
    assert.deepEqual([w.active, w.plus, w.empty], [2, 1, 0]);
    const idle = R.windows([tr(1.5, 1)], T0, T0 + 3 * D, 1);
    assert.deepEqual([idle.active, idle.plus, idle.empty], [1, 1, 2]);
});

test('windows: a trade on a border belongs to the later window, one closed at the very end is not lost', () => {
    const w = R.windows([tr(1, 1), tr(2, 1)], T0, T0 + 2 * D, 1);
    assert.deepEqual(w.list.map(x => x.n), [0, 2]);
});

test('build: the fresh period is the last 30 % and is counted separately', () => {
    const trades = [...Array.from({ length: 25 }, (_, i) => tr(i * 0.8, 1)), ...Array.from({ length: 12 }, (_, i) => tr(21 + i * 0.7, -2))];
    const r = R.build({ trades, coins: [{ sym: 'AAAUSDT', since: T0 }], from: T0, to: T0 + 30 * D });
    assert.equal((r.split - T0) / D, 21);
    assert.equal(r.before.n, 25); assert.equal(r.fresh.n, 12);
    assert.equal(r.verdict, 'faded');
    assert.deepEqual(Object.keys(r.windows), ['day', 'week']);
    assert.ok(R.build({ trades, coins: [], from: T0, to: T0 + 90 * D }).windows.month);
});

test('verdict: few trades give no conclusion; otherwise it follows the signs of both periods', () => {
    const s = (n, pnlUsd) => ({ n, pnlUsd });
    assert.equal(R.verdict(s(100, 5), s(9, 5)), 'few');
    assert.equal(R.verdict(s(15, 5), s(14, 5)), 'few');
    assert.equal(R.verdict(s(0, 0), s(50, 5)), 'few');
    assert.equal(R.verdict(s(50, 5), s(20, 5)), 'both');
    assert.equal(R.verdict(s(50, 5), s(20, 0)), 'faded');
    assert.equal(R.verdict(s(50, -5), s(20, 5)), 'late');
    assert.equal(R.verdict(s(50, -5), s(20, -5)), 'minus');
});

test('build: coins from best to worst, idle last; a young coin and a profit made by a single coin are marked', () => {
    const trades = [tr(1, 9, 'BBBUSDT'), tr(2, -3, 'AAAUSDT'), tr(28, -1, 'BBBUSDT')];
    const coins = ['AAAUSDT', 'BBBUSDT', 'CCCUSDT'].map(sym => ({ sym, since: sym === 'CCCUSDT' ? T0 + 20 * D : T0 }));
    const r = R.build({ trades, coins, from: T0, to: T0 + 30 * D });
    assert.deepEqual(r.coins.map(c => c.sym), ['BBBUSDT', 'AAAUSDT', 'CCCUSDT']);
    assert.deepEqual(r.coins.map(c => c.short), [null, null, T0 + 20 * D]);
    assert.equal(r.coins[0].fresh, -1);
    assert.equal(r.oneCoin, 'BBBUSDT');
    assert.equal(R.build({ trades: [tr(1, 1, 'AAAUSDT'), tr(1, 1, 'BBBUSDT')], coins, from: T0, to: T0 + 30 * D }).oneCoin, null);
});

test('build: trades closed before the period (the warm-up day) are left out', () => {
    const r = R.build({ trades: [tr(-0.5, 5), tr(1, 1)], coins: [{ sym: 'AAAUSDT', since: T0 - D }], from: T0, to: T0 + 7 * D });
    assert.equal(r.total.n, 1);
});

test('pages cover the whole range without gaps or overlaps', () => {
    const p = R.pages(0, 2500, 1000);
    assert.deepEqual(p.map(x => [x.start / 60e3, (x.end + 1) / 60e3]), [[0, 1000], [1000, 2000], [2000, 2500]]);
});
