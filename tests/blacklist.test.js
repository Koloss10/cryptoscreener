// Тести чорного списку монет: node --test tests/
const test = require('node:test');
const assert = require('node:assert/strict');
const B = require('../js/shell/blacklist.js');

const memory = (init = {}) => { const m = { ...init }; return { m, getItem: k => (k in m ? m[k] : null), setItem: (k, v) => { m[k] = String(v); } }; };

test('parse: short names, separators, pairs with a slash; repeats and junk are dropped', () => {
    assert.deepEqual(B.parse('pepe, DOGEUSDT;1000shib  sol/usdt pepe'), ['PEPEUSDT', 'DOGEUSDT', '1000SHIBUSDT', 'SOLUSDT']);
    assert.deepEqual(B.parse('<b>, ---, ї'), []);
    assert.deepEqual(B.parse(null), []);
    assert.equal(B.parse(Array.from({ length: 300 }, (_, i) => 'AA' + i).join(' ')).length, B.MAX);
    assert.equal(B.format(['PEPEUSDT', 'SOLUSDT']), 'PEPE, SOL');
});

test('store: keeps the list between visits, reports changes and survives a corrupted or closed storage', () => {
    const s = memory();
    let changes = 0;
    const a = B.createStore(s, () => { changes++; });
    a.setText('pepe');
    assert.equal(changes, 1); assert.ok(a.has('PEPEUSDT')); assert.ok(!a.has('SOLUSDT'));
    assert.deepEqual(B.createStore(s).list(), ['PEPEUSDT']);
    a.setText(''); assert.deepEqual(B.createStore(s).list(), []);
    for (const bad of ['{oops', '5', '{"a":1}']) assert.deepEqual(B.createStore(memory({ [B.STORE_KEY]: bad })).list(), []);
    const closed = B.createStore({ getItem: () => { throw new Error('denied'); }, setItem: () => { throw new Error('denied'); } });
    closed.setText('sol'); assert.ok(closed.has('SOLUSDT'));
});
