// Юніт-тести конструктора екрана: node --test tests/
const test = require('node:test');
const assert = require('node:assert/strict');
const K = require('../js/cons/cons-core.js');

test('default layout: big chart and two widgets, all six widget kinds exist', () => {
    const l = K.normalize(null);
    assert.equal(l.preset, 'main3');
    assert.deepEqual(l.slots.map(s => s.w), ['chart', 'list', 'book']);
    assert.equal(Object.keys(K.WIDGETS).length, 6);
    const bad = K.normalize({ preset: 'x', slots: [{ w: 'evil', sym: 'lol', tf: '7m', group: 'z' }] });
    assert.deepEqual(bad.slots[0], { w: 'chart', sym: 'BTCUSDT', tf: '5m', group: 'a' });
});

test('changing the preset keeps the first slots', () => {
    let l = K.setSlot(K.normalize(null), 0, { sym: 'ETHUSDT', tf: '1h' });
    l = K.setPreset(l, 'six');
    assert.equal(l.slots.length, 6); assert.equal(l.slots[0].sym, 'ETHUSDT'); assert.equal(l.slots[0].tf, '1h');
    assert.equal(K.setPreset(l, 'two').slots.length, 2);
});

test('pick changes the coin in every slot of the same group only', () => {
    let l = K.normalize({ preset: 'four', slots: [{ w: 'list', group: 'a' }, { w: 'chart', group: 'a' }, { w: 'chart', group: 'b' }, { w: 'book', group: '' }] });
    l = K.pick(l, 0, 'SOLUSDT');
    assert.deepEqual(l.slots.map(s => s.sym), ['SOLUSDT', 'SOLUSDT', 'BTCUSDT', 'BTCUSDT']);
    l = K.pick(l, 3, 'XRPUSDT');
    assert.deepEqual(l.slots.map(s => s.sym), ['SOLUSDT', 'SOLUSDT', 'BTCUSDT', 'XRPUSDT'], 'без групи — лише свій слот');
    assert.equal(K.pick(l, 0, '<b>'), l);
});

test('export and import round-trip; junk is refused', () => {
    const l = K.pick(K.normalize({ preset: 'two' }), 0, 'ADAUSDT');
    assert.deepEqual(K.importJson(K.exportJson(l)), l);
    assert.equal(K.importJson('nope'), null);
    assert.equal(K.importJson('{"slots":[]}'), null);
});
