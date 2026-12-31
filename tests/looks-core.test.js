// Вигляди Scope (Термінал, Стрічка, Багато графіків): чисті обчислення для плотностей і стакану
const test = require('node:test');
const assert = require('node:assert/strict');
const L = require('../js/shell/looks-core.js');

const w = (symbol, side, distPct, usd) => ({ symbol, side, distPct, usd, price: 1 });

test('normalizeLook: невідоме значення стає «Терміналом»', () => {
    assert.equal(L.normalizeLook('feed'), 'feed');
    assert.equal(L.normalizeLook('grid'), 'grid');
    assert.equal(L.normalizeLook('nope'), 'terminal');
    assert.equal(L.normalizeLook(undefined), 'terminal');
});

test('ladder: продавці зверху від дальнього до ближнього, покупці знизу від ближнього; вхід не змінюється', () => {
    const list = [w('A', 'ask', 0.5, 1), w('B', 'bid', 0.9, 2), w('C', 'ask', 1.5, 3), w('D', 'bid', 0.1, 4)];
    const r = L.ladder(list);
    assert.deepEqual(r.asks.map(x => x.symbol), ['C', 'A']);
    assert.deepEqual(r.bids.map(x => x.symbol), ['D', 'B']);
    assert.equal(r.max, 4);
    assert.deepEqual(list.map(x => x.symbol), ['A', 'B', 'C', 'D']);
    assert.equal(L.ladder(list, 1).bids.length, 1);
});

test('matrix: монета в рядку, відстань у стовпці, суми складаються, бік за більшою сумою, найбільші зверху', () => {
    const r = L.matrix([w('A', 'bid', 0.1, 10), w('A', 'ask', 0.15, 30), w('B', 'bid', 3, 100), w('A', 'bid', 0.5, 5)]);
    assert.deepEqual(r.rows.map(x => x.symbol), ['B', 'A']);
    assert.deepEqual(r.rows[0].cells.map(c => c && c.usd), [null, null, null, 100]);
    assert.deepEqual(r.rows[1].cells[0], { usd: 40, side: 'ask' });
    assert.deepEqual(r.rows[1].cells[1], { usd: 5, side: 'bid' });
    assert.equal(r.max, 100);
});

test('bookLevels: рівні стакану збираються у кроки від найкращої ціни', () => {
    const asks = [['100.01', '1'], ['100.02', '2'], ['100.2', '1'], ['101', '5']];
    const r = L.bookLevels(asks, 'ask', 0.1, 2);
    assert.equal(r.length, 2);
    assert.equal(Math.round(r[0].usd), 300);
    assert.equal(Math.round(r[1].usd), 100);
    const bids = L.bookLevels([['99.99', '1'], ['99.95', '1'], ['99.8', '2']], 'bid', 0.1, 6);
    assert.equal(bids.length, 2);
    assert.ok(bids[0].price > bids[1].price);
    assert.deepEqual(L.bookLevels([], 'bid', 0.1, 6), []);
    assert.deepEqual(L.bookLevels(asks, 'ask', 0, 6), []);
});
