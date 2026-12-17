// Тести карти плотностей «кола» (densmap-core.js): node --test tests/
const { test } = require('node:test');
const assert = require('node:assert/strict');
const M = require('../js/density/densmap-core.js');

const walls = [
    { symbol: 'BTCUSDT', side: 'bid', usd: 4e6, distPct: 0.5, eatMin: 20, price: 100 },
    { symbol: 'ETHUSDT', side: 'ask', usd: 1e6, distPct: 4, eatMin: 3, price: 10 },
    { symbol: 'XUSDT', side: 'ask', usd: 1e6, distPct: 9, eatMin: 3, price: 1 }
];

test('layout: buyers below the centre, sellers above, closer to the price nearer the centre, size by amount', () => {
    const L = M.layout(walls, 400, 400, 5);
    assert.equal(L.items.length, 2);                                  // 9% — далі за межу 5%
    const bid = L.items.find(i => i.wall.side === 'bid'), ask = L.items.find(i => i.wall.side === 'ask');
    assert.ok(bid.y > L.cy && ask.y < L.cy);
    const dist = it => Math.hypot(it.x - L.cx, it.y - L.cy);
    assert.ok(dist(bid) < dist(ask));
    assert.ok(bid.r > ask.r);
    assert.equal(bid.gold, true); assert.equal(ask.gold, false);
    assert.deepEqual(L.rings.map(r => r.pct), [1, 5]);
    // кути стабільні між оновленнями
    assert.deepEqual(M.layout(walls, 400, 400, 5).items.map(i => [i.x, i.y]), L.items.map(i => [i.x, i.y]));
});

test('hit finds the circle under the pointer, nothing on empty space', () => {
    const L = M.layout(walls, 400, 400, 5);
    const it = L.items[0];
    assert.equal(M.hit(L.items, it.x, it.y), it);
    assert.equal(M.hit(L.items, 1, 1), null);
    assert.equal(M.layout([], 100, 100).items.length, 0);
});
