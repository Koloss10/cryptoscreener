// Тести автоматичних рівнів і трендових ліній (levels-core.js): node --test tests/
const { test } = require('node:test');
const assert = require('node:assert/strict');
const L = require('../js/charts/levels-core.js');

// Свічки з ряду закриттів; тіні ± w
const fromCloses = (cl, w = 0.05) => cl.map((c, i) => ({ time: i, open: i ? cl[i - 1] : c, high: c + w, low: c - w, close: c }));

test('pivots: a local top and bottom inside the window, the unconfirmed tail is skipped', () => {
    const cs = fromCloses([1, 2, 3, 4, 5, 6, 5, 4, 3, 2, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11]);
    const p = L.pivots(cs, 3, 3);
    assert.deepEqual(p.map(x => [x.i, x.kind]), [[5, 'high'], [10, 'low']]);
});

test('findLevels: a range bounced off several times gives support and resistance with touch counts', () => {
    // ціна ходить між 100 і 110 (синус), остання — посередині
    const cl = Array.from({ length: 200 }, (_, i) => 105 + 5 * Math.sin(i / 6));
    const lv = L.findLevels(fromCloses(cl), { tf: '15m', minTouches: 3 });
    const res = lv.find(l => l.kind === 'resistance'), sup = lv.find(l => l.kind === 'support');
    assert.ok(res && Math.abs(res.price - 110) < 0.5, JSON.stringify(lv));
    assert.ok(sup && Math.abs(sup.price - 100) < 0.5, JSON.stringify(lv));
    assert.ok(res.touches >= 3 && sup.touches >= 3);
});

test('findLevels: a level the price broke and left behind is dropped', () => {
    // діапазон 100–110, потім ціна йде на 130 і тримається там
    const cl = [...Array.from({ length: 120 }, (_, i) => 105 + 5 * Math.sin(i / 6)), ...Array.from({ length: 60 }, (_, i) => 112 + i * 0.3)];
    const lv = L.findLevels(fromCloses(cl), { tf: '15m', minTouches: 2 });
    assert.equal(lv.some(l => Math.abs(l.price - 100) < 0.5 && l.kind === 'support'), true);   // підтримка внизу лишається
    assert.equal(lv.some(l => Math.abs(l.price - 110) < 0.5 && l.kind === 'resistance'), false); // пробитий опір зник
    assert.deepEqual(L.findLevels(fromCloses([1, 2, 3])), []);
});

test('findTrendLines: rising lows give a support line that reaches the last candle', () => {
    // висхідний тренд із хвилями: мінімуми ростуть рівно
    const cl = Array.from({ length: 160 }, (_, i) => 100 + i * 0.1 + 2 * Math.abs(Math.sin(i / 8)));
    const lines = L.findTrendLines(fromCloses(cl, 0.01), { tf: '1h', tol: 0.004 });
    const sup = lines.find(l => l.kind === 'support');
    assert.ok(sup, JSON.stringify(lines));
    assert.equal(sup.i2, cl.length - 1);
    assert.ok(sup.p2 > sup.p1);
    assert.ok(sup.touches >= 3);
    assert.deepEqual(L.findTrendLines(fromCloses([1, 2, 3])), []);
});
