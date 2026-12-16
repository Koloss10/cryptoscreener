// Юніт-тести ядра вкладки «Графіки»: node --test tests/
const test = require('node:test');
const assert = require('node:assert/strict');
const C = require('../charts-core.js');
const M = require('../metrics.js');

const row = (symbol, o = {}) => ({ symbol, price: 1, chg24: null, chg5: null, chg15: null, chg60: null, vol24: null, vol1h: null, spike: null, natr5: null, funding: null, ...o });
const ws = o => C.normalizeSpace(o, 0);

test('pickRows sorts by 24h gain, descending, and limits the grid', () => {
    const rows = [row('AUSDT', { chg24: 2 }), row('BUSDT', { chg24: 9 }), row('CUSDT', { chg24: -4 })];
    assert.deepEqual(C.pickRows(rows, ws({ sort: 'gain24', limit: 6 })).map(r => r.symbol), ['BUSDT', 'AUSDT', 'CUSDT']);
    assert.deepEqual(C.pickRows(rows, ws({ sort: 'loss24' })).map(r => r.symbol), ['CUSDT', 'AUSDT', 'BUSDT']);
    const many = Array.from({ length: 30 }, (_, i) => row('X' + i + 'USDT', { chg24: i }));
    assert.equal(C.pickRows(many, ws({ limit: 12 })).length, 12);
    assert.equal(C.pickRows(many, ws({ limit: 7 })).length, 9);   // невідомий ліміт → типовий 9
});

test('pickRows puts coins without the metric last instead of dropping them', () => {
    const rows = [row('AUSDT', { natr5: null }), row('BUSDT', { natr5: 1 }), row('CUSDT', { natr5: 3 })];
    assert.deepEqual(C.pickRows(rows, ws({ sort: 'natr' })).map(r => r.symbol), ['CUSDT', 'BUSDT', 'AUSDT']);
});

test('pickRows: 15m move sorts by absolute change', () => {
    const rows = [row('AUSDT', { chg15: 1 }), row('BUSDT', { chg15: -5 }), row('CUSDT', { chg15: 3 })];
    assert.deepEqual(C.pickRows(rows, ws({ sort: 'move15' })).map(r => r.symbol), ['BUSDT', 'CUSDT', 'AUSDT']);
});

test('pickRows filters by search, minimum hourly volume, NATR and favourites', () => {
    const rows = [row('BTCUSDT', { vol1h: 5e6, natr5: 0.5 }), row('SOLUSDT', { vol1h: 2e6, natr5: 2 }), row('DOGEUSDT', { vol1h: null, natr5: 3 })];
    assert.deepEqual(C.pickRows(rows, ws({ search: 'sol' })).map(r => r.symbol), ['SOLUSDT']);
    assert.deepEqual(C.pickRows(rows, ws({ minVol1h: 3e6 })).map(r => r.symbol), ['BTCUSDT']);
    assert.deepEqual(C.pickRows(rows, ws({ minNatr: 1, sort: 'natr' })).map(r => r.symbol), ['DOGEUSDT', 'SOLUSDT']);
    assert.deepEqual(C.pickRows(rows, ws({ favOnly: true }), ['DOGEUSDT']).map(r => r.symbol), ['DOGEUSDT']);
});

test('candlesFor aggregates 1m candles into the card timeframe', () => {
    const MIN = 60000;
    const cs = Array.from({ length: 30 }, (_, i) => ({ time: i * MIN, open: 10, high: 11, low: 9, close: 10, vol: 1, quote: 10 }));
    assert.equal(C.candlesFor(cs, '1m', M.aggregate).length, 30);
    assert.equal(C.candlesFor(cs, '5m', M.aggregate).length, 6);
    assert.equal(C.candlesFor(cs, '15m', M.aggregate).length, 2);
    assert.equal(C.candlesFor(cs, '1m', M.aggregate, 10).length, 10);
    assert.deepEqual(C.candlesFor(null, '5m', M.aggregate), []);
});

test('layout maps the price range onto the canvas (high at top, low at bottom)', () => {
    const cs = [{ open: 100, high: 110, low: 90, close: 105 }, { open: 105, high: 108, low: 100, close: 101 }];
    const L = C.layout(cs, 200, 100, 0);
    assert.equal(L.min, 90); assert.equal(L.max, 110);
    assert.equal(L.items.length, 2);
    assert.equal(L.items[0].hi, 0); assert.equal(L.items[0].lo, 100);
    assert.ok(L.items[0].up); assert.ok(!L.items[1].up);
    assert.ok(Math.abs(L.items[0].y - 25) < 1e-9);          // тіло зверху = 105
    assert.ok(Math.abs(L.items[0].h - 25) < 1e-9);          // від 105 до 100
    assert.ok(L.items[1].cx > L.items[0].cx);
});

test('layout handles a flat price and empty input without dividing by zero', () => {
    const flat = C.layout([{ open: 5, high: 5, low: 5, close: 5 }], 100, 50, 0);
    assert.equal(flat.items[0].y, 25);
    assert.ok(flat.items[0].h >= 1);
    assert.deepEqual(C.layout([], 100, 50).items, []);
    assert.deepEqual(C.layout([{ open: 'x' }], 100, 50).items, []);
});

test('normalizeState repairs broken storage and keeps valid workspaces and favourites', () => {
    const d = C.normalizeState(null);
    assert.equal(d.spaces.length, 3); assert.equal(d.active, 0); assert.deepEqual(d.favs, []);
    const s = C.normalizeState({ spaces: [{ name: 'Мій', sort: 'bogus', tf: '1h', cols: 9 }], active: 5, favs: ['BTCUSDT', 'BTCUSDT', '<img>', 3] });
    assert.equal(s.spaces[0].name, 'Мій');
    assert.equal(s.spaces[0].sort, 'gain24');
    assert.equal(s.spaces[0].tf, '5m');
    assert.equal(s.spaces[0].cols, 3);
    assert.equal(s.active, 0);
    assert.deepEqual(s.favs, ['BTCUSDT']);
    const many = C.normalizeState({ spaces: Array.from({ length: 20 }, () => ({})) });
    assert.equal(many.spaces.length, C.MAX_SPACES);
});

test('addSpace copies the active workspace, removeSpace keeps at least one', () => {
    let s = C.normalizeState({ spaces: [{ name: 'A', sort: 'natr', tf: '1m' }] });
    s = C.addSpace(s, 'Б');
    assert.equal(s.spaces.length, 2); assert.equal(s.active, 1);
    assert.equal(s.spaces[1].name, 'Б'); assert.equal(s.spaces[1].sort, 'natr'); assert.equal(s.spaces[1].tf, '1m');
    s = C.removeSpace(s, 1);
    assert.equal(s.spaces.length, 1); assert.equal(s.active, 0);
    assert.equal(C.removeSpace(s, 0).spaces.length, 1);
});

test('toggleFav adds and removes a symbol', () => {
    let s = C.normalizeState({});
    s = C.toggleFav(s, 'ETHUSDT');
    assert.deepEqual(s.favs, ['ETHUSDT']);
    s = C.toggleFav(s, 'ETHUSDT');
    assert.deepEqual(s.favs, []);
});
