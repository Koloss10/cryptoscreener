// Юніт-тести ядра вкладки «Графіки»: node --test tests/
const test = require('node:test');
const assert = require('node:assert/strict');
const C = require('../js/charts/charts-core.js');
const M = require('../js/shell/metrics.js');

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
    assert.equal(d.spaces.length, 2); assert.equal(d.active, 0); assert.deepEqual(d.favs, []);
    // як у Digash: два простори — «Топ росту» і «Угоди», обидва 5m
    assert.deepEqual(d.spaces.map(x => [x.name, x.sort, x.tf, x.locked]), [['Топ росту', 'gain24', '5m', false], ['Угоди', 'trades', '5m', false]]);
    const s = C.normalizeState({ spaces: [{ name: 'Мій', sort: 'bogus', tf: '7h', cols: 9 }], active: 5, favs: ['BTCUSDT', 'BTCUSDT', '<img>', 3] });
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

test('1h and 4h are valid workspace timeframes', () => {
    assert.equal(C.normalizeSpace({ tf: '1h' }, 0).tf, '1h');
    assert.equal(C.normalizeSpace({ tf: '4h' }, 0).tf, '4h');
    assert.equal(C.isHtf('1h'), true); assert.equal(C.isHtf('15m'), false);
});

test('klineUrl: Binance Futures or Bybit for every card timeframe, up to 1000 candles, only valid symbols', () => {
    assert.equal(C.klineUrl('binance', 'BTCUSDT', '1h'), 'https://fapi.binance.com/fapi/v1/klines?symbol=BTCUSDT&interval=1h&limit=60');
    assert.equal(C.klineUrl('bybit', 'ETHUSDT', '4h', 30), 'https://api.bybit.com/v5/market/kline?category=linear&symbol=ETHUSDT&interval=240&limit=30');
    assert.equal(C.klineUrl('binance', 'BTCUSDT', '5m', 500), 'https://fapi.binance.com/fapi/v1/klines?symbol=BTCUSDT&interval=5m&limit=500');
    assert.equal(C.klineUrl('bybit', 'BTCUSDT', '1d', 5000), 'https://api.bybit.com/v5/market/kline?category=linear&symbol=BTCUSDT&interval=D&limit=1000');
    assert.equal(C.klineUrl('binance', 'BTCUSDT', '1d'), 'https://fapi.binance.com/fapi/v1/klines?symbol=BTCUSDT&interval=1d&limit=60');
    assert.equal(C.klineUrl('binance', 'BTCUSDT', '7h'), null);
    assert.equal(C.klineUrl('binance', 'BTC/USDT&x=1', '1h'), null);
});

test('1d is a card timeframe that always comes from the exchange', () => {
    assert.equal(C.TFS['1d'], 1440);
    assert.equal(C.isHtf('1d'), true);
    assert.equal(C.normalizeSpace({ tf: '1d' }, 0).tf, '1d');
});

test('mergeCandles: exchange history plus stream, sorted, the stream wins on the same candle', () => {
    const h = [{ time: 1, close: 1 }, { time: 2, close: 2 }, { time: 3, close: 3 }];
    const live = [{ time: 3, close: 30 }, { time: 4, close: 4 }];
    assert.deepEqual(C.mergeCandles(h, live).map(c => [c.time, c.close]), [[1, 1], [2, 2], [3, 30], [4, 4]]);
    assert.deepEqual(C.mergeCandles(null, live).map(c => c.time), [3, 4]);
    assert.deepEqual(C.mergeCandles([{ time: NaN }], []), []);
});

test('views: zoom keeps the candle under the cursor, pan stays inside the loaded history', () => {
    // 200 свічок, видно 60 останніх
    let v = C.clampView({ bars: 60, end: 0 }, 200);
    assert.deepEqual(v, { bars: 60, end: 0 });
    // наближення з курсором на правому краї: видно менше свічок, останні лишаються видимими
    v = C.zoomView(v, 200, 0.5, 1);
    assert.deepEqual(v, { bars: 30, end: 0 });
    // наближення з курсором посередині: свічка під курсором (15 від правого краю) там і лишається
    const mid = C.zoomView({ bars: 60, end: 0 }, 200, 0.5, 0.5);
    assert.equal(mid.bars, 30);
    assert.equal(mid.end + 0.5 * mid.bars, 0 + 0.5 * 60);
    // віддалення не виходить за межі історії
    assert.deepEqual(C.zoomView({ bars: 60, end: 0 }, 200, 10, 1), { bars: 200, end: 0 });
    // не ближче, ніж MIN_BARS свічок
    assert.equal(C.zoomView({ bars: 20, end: 0 }, 200, 0.1, 1).bars, C.MIN_BARS);
    // прокрутка в історію і назад
    assert.deepEqual(C.panView({ bars: 60, end: 0 }, 200, 25), { bars: 60, end: 25 });
    assert.deepEqual(C.panView({ bars: 60, end: 0 }, 200, 500), { bars: 60, end: 140 });
    assert.deepEqual(C.panView({ bars: 60, end: 10 }, 200, -50), { bars: 60, end: 0 });
    // мало свічок — видно всі
    assert.deepEqual(C.clampView({ bars: 60, end: 5 }, 8), { bars: 8, end: 0 });
    assert.deepEqual(C.clampView(null, 0), { bars: 0, end: 0 });
    // що видно і коли дочитувати історію
    const cs = Array.from({ length: 30 }, (_, i) => ({ time: i }));
    assert.deepEqual(C.sliceView(cs, { bars: 15, end: 2 }).map(c => c.time), Array.from({ length: 15 }, (_, i) => 13 + i));
    assert.equal(C.atOldest({ bars: 60, end: 140 }, 200), true);
    assert.equal(C.atOldest({ bars: 60, end: 0 }, 200), false);
});

test('crosshair: price at a height and candle at a position', () => {
    const cs = [{ open: 10, high: 20, low: 10, close: 20 }, { open: 20, high: 20, low: 10, close: 10 }];
    const L = C.layout(cs, 100, 110, 5, 0);
    assert.equal(C.priceAtY(L, 5), 20);
    assert.equal(C.priceAtY(L, 105), 10);
    assert.equal(C.indexAtX(L, 10), 0);
    assert.equal(C.indexAtX(L, 99), 1);
    assert.equal(C.indexAtX(L, 500), 1);
    assert.equal(C.priceAtY(C.layout([], 10, 10), 5), null);
});

test('candles per card: a workspace setting from 50 to 1000, 60 by default', () => {
    assert.equal(C.normalizeSpace({}, 0).bars, 60);
    assert.equal(C.normalizeSpace({ bars: 1000 }, 0).bars, 1000);
    assert.equal(C.normalizeSpace({ bars: 7 }, 0).bars, 60);
});

test('parseKlines: Binance rows and Bybit newest-first list both come out oldest first', () => {
    const bn = C.parseKlines('binance', [[1000, '1', '2', '0.5', '1.5', '10', 0, '15'], [2000, '1.5', '2', '1', '1.8', '5', 0, '9']]);
    assert.deepEqual(bn.map(c => [c.time, c.close, c.quote]), [[1000, 1.5, 15], [2000, 1.8, 9]]);
    assert.deepEqual(bn.map(c => c.trades), [undefined, undefined]);              // без 9-го поля угод немає
    const bt = C.parseKlines('binance', [[1000, '1', '2', '0.5', '1.5', '10', 0, '15', 42]]);
    assert.equal(bt[0].trades, 42);
    const bb = C.parseKlines('bybit', { retCode: 0, result: { list: [['2000', '1.5', '2', '1', '1.8', '5', '9'], ['1000', '1', '2', '0.5', '1.5', '10', '15']] } });
    assert.deepEqual(bb.map(c => c.time), [1000, 2000]);
    assert.deepEqual(C.parseKlines('bybit', { retCode: 10001, result: {} }), []);
    assert.deepEqual(C.parseKlines('binance', { code: -1121 }), []);
    assert.deepEqual(C.parseKlines('binance', [[1, 'x', '1', '1', '1', '1', 0, '1']]), []);
});

test('layout with a volume strip keeps prices above it and scales volume bars to the biggest one', () => {
    const cs = [{ open: 1, high: 2, low: 1, close: 2, quote: 100 }, { open: 2, high: 3, low: 1, close: 1, quote: 50 }];
    const L = C.layout(cs, 100, 100, 0, 20);
    assert.ok(Math.max(...L.items.map(i => i.lo)) <= 80 + 1e-9);                // ціни не заходять у смугу обсягу
    assert.equal(L.items[0].vh, 18); assert.equal(L.items[1].vh, 9);
    assert.equal(L.items[0].vy + L.items[0].vh, 100);
    assert.equal(C.layout(cs, 100, 100, 0).items[0].vh, 0);                       // без смуги — як раніше
});

test('range filters: empty bounds do nothing, units are millions for volume and percent for funding', () => {
    const rows = [
        { symbol: 'AUSDT', vol24: 5e6, chg24: 3, funding: 0.0005 },
        { symbol: 'BUSDT', vol24: 50e6, chg24: -2, funding: -0.0001 },
        { symbol: 'CUSDT', vol24: 500e6, chg24: 12, funding: null }
    ];
    const pick = filters => C.rankRows(rows, ws({ sort: 'alpha', filters })).map(r => r.symbol);
    assert.deepEqual(pick([{ key: 'vol24', min: 10, max: null }]), ['BUSDT', 'CUSDT']);
    assert.deepEqual(pick([{ key: 'vol24', min: 10, max: 100 }]), ['BUSDT']);
    assert.deepEqual(pick([{ key: 'chg24', min: null, max: 5 }]), ['AUSDT', 'BUSDT']);
    assert.deepEqual(pick([{ key: 'funding', min: 0.01, max: null }]), ['AUSDT']);           // 0.01 % = 0.0001
    assert.deepEqual(pick([{ key: 'funding', min: -1, max: 1 }]), ['AUSDT', 'BUSDT']);       // без значення не проходить
    assert.deepEqual(ws({ filters: [{ key: 'vol24', min: null, max: null }, { key: 'nope', min: 1 }] }).filters, []);
});

test('several sort rules: coins with the best average place across all rules come first', () => {
    const rows = [
        { symbol: 'AUSDT', chg24: 10, vol1h: 1 },    // 1-е за ростом, 3-є за обсягом → 0+2
        { symbol: 'BUSDT', chg24: 5, vol1h: 5 },     // 2-е і 2-е → 1+1
        { symbol: 'CUSDT', chg24: 1, vol1h: 9 }      // 3-є і 1-е → 2+0
    ];
    assert.deepEqual(C.rankRows(rows, ws({ sorts: ['gain24', 'vol1h'] })).map(r => r.symbol), ['AUSDT', 'BUSDT', 'CUSDT']);
    rows[1].vol1h = 10;                               // B: 1+0 = 1 — найкраще
    assert.deepEqual(C.rankRows(rows, ws({ sorts: ['gain24', 'vol1h'] })).map(r => r.symbol)[0], 'BUSDT');
    // старе одне поле sort стає списком sorts; повтори й невідомі відкидаються
    assert.deepEqual(ws({ sort: 'vol24' }).sorts, ['vol24']);
    assert.deepEqual(ws({ sorts: ['natr', 'natr', 'bad', 'spike', 'vol24', 'gain24'] }).sorts, ['natr', 'spike', 'vol24']);
    assert.equal(ws({ sorts: ['natr', 'spike'] }).sort, 'natr');
});

test('keepOrder holds the previous order until the next re-sort, new coins go after, dropped coins vanish', () => {
    const ranked = ['C', 'A', 'D'].map(symbol => ({ symbol }));
    assert.deepEqual(C.keepOrder(ranked, ['A', 'B', 'C']).map(r => r.symbol), ['A', 'C', 'D']);
    assert.deepEqual(C.keepOrder(ranked, null).map(r => r.symbol), ['C', 'A', 'D']);
    assert.equal(ws({ resort: 30 }).resort, 30); assert.equal(ws({ resort: 7 }).resort, 0); assert.equal(ws({ resort: -1 }).resort, -1);
});

test('formation marks: fresh formations of the chosen type, newest per coin', () => {
    const now = 10 * 3600e3;
    const sg = (symbol, type, ago, side = 'long') => ({ symbol, type, side, time: now - ago * 60000 });
    const list = [sg('AUSDT', 'breakout', 5), sg('AUSDT', 'surge', 2, 'short'), sg('BUSDT', 'retest', 50), sg('CUSDT', 'nope', 1)];
    const any = C.formationMarks(list, 'any', now);
    assert.deepEqual([...any.keys()], ['AUSDT']);
    assert.equal(any.get('AUSDT').type, 'surge');
    assert.equal(C.formationMarks(list, 'breakout', now).get('AUSDT').type, 'breakout');
    assert.equal(C.formationMarks(list, 'none', now).size, 0);
    assert.equal(ws({ formation: 'bounce' }).formation, 'bounce'); assert.equal(ws({ formation: 'x' }).formation, 'none');
});

test('EMA line and chart options of a workspace', () => {
    const cs = [1, 2, 3, 4, 5].map(close => ({ close }));
    const e = C.emaLine(cs, 3);
    assert.deepEqual(e.slice(0, 2), [null, null]);
    assert.equal(e[2], 2);
    assert.equal(e[3], 3); assert.equal(e[4], 4);
    assert.deepEqual(C.emaLine(cs, 10), [null, null, null, null, null]);
    assert.deepEqual(ws({ ema: [200, 7, 20] }).ema, [20, 200]);
    assert.equal(ws({}).dayRange, true); assert.equal(ws({ showVol: false }).showVol, false);
    assert.equal(ws({ cols: 6, limit: 24 }).limit, 24);
});

test('price scale: a manual range overrides autoscale; scale and pan keep the span sensible', () => {
    const cs = [{ time: 0, open: 10, high: 12, low: 9, close: 11 }, { time: 60000, open: 11, high: 13, low: 10, close: 12 }];
    const auto = C.layout(cs, 100, 100, 0, 0);
    assert.equal(auto.min, 9); assert.equal(auto.max, 13);
    const man = C.layout(cs, 100, 100, 0, 0, { min: 0, max: 20 });
    assert.equal(man.min, 0); assert.equal(man.max, 20);
    assert.equal(C.layout(cs, 100, 100, 0, 0, { min: 5, max: 5 }).min, 9);          // зіпсована шкала — автомасштаб
    assert.deepEqual(C.scaleRange({ min: 10, max: 20 }, 2), { min: 5, max: 25 });
    assert.deepEqual(C.scaleRange({ min: 10, max: 20 }, 0.5), { min: 12.5, max: 17.5 });
    assert.deepEqual(C.panRange({ min: 10, max: 20 }, 50, 100), { min: 15, max: 25 });
});

test('drawings: time maps to x and back; broken drawings are dropped and the list is capped', () => {
    const cs = Array.from({ length: 10 }, (_, i) => ({ time: i * 60000, open: 1, high: 1, low: 1, close: 1 }));
    assert.equal(C.xAtTime(cs, 0, 10), 5);
    assert.equal(C.xAtTime(cs, 90000, 10), 20);
    assert.equal(C.timeAtX(cs, 20, 10), 90000);
    const ok = C.normalizeDrawings([{ type: 'h', price: 5 }, { type: 't', t1: 1, p1: 2, t2: 3, p2: 4 }, { type: 'h', price: -1 }, { type: 't', t1: 1, p1: 2, t2: 1, p2: 4 }, null, { type: 'x' }]);
    assert.deepEqual(ok, [{ type: 'h', price: 5 }, { type: 't', t1: 1, p1: 2, t2: 3, p2: 4 }]);
    assert.equal(C.normalizeDrawings(Array.from({ length: 50 }, (_, i) => ({ type: 'h', price: i + 1 }))).length, C.MAX_DRAWINGS);
});

test('screener view flags: headers shown and shared crosshair on by default (like Digash); old heads/sync ignored; vola24 is the 24h range in % of the low', () => {
    const d = C.normalizeState(null);
    assert.deepEqual([d.hideHeads, d.crossSync, d.alertsOnly, d.folded], [false, true, false, false]);
    const old = C.normalizeState({ heads: false, sync: false });             // збережене до 20.12.2026 — отримує нові типові
    assert.deepEqual([old.hideHeads, old.crossSync], [false, true]);
    const s = C.normalizeState({ hideHeads: 1, crossSync: 0, alertsOnly: true, folded: 0 });
    assert.deepEqual([s.hideHeads, s.crossSync, s.alertsOnly, s.folded], [true, false, true, false]);
    assert.equal(C.vola24({ high24: 110, low24: 100 }), 10);
    assert.equal(C.vola24({ high24: 110 }), null);
    assert.equal(C.vola24({ high24: 90, low24: 100 }), null);
    assert.equal(C.vola24(null), null);
});

test('timeframe labels are Cyrillic like Digash, keys stay Latin', () => {
    assert.deepEqual(Object.keys(C.TFS).map(C.tfLabel), ['1м', '3м', '5м', '15м', '30м', '1г', '2г', '4г', '6г', '12г', '1д', '1т', '1міс']);
    assert.equal(C.tfLabel('7h'), '7h');
});

test('stats24: trades summed over the last 288 five-minute candles, correlation with BTC over the same day', () => {
    const mk = (n, f) => Array.from({ length: n }, (_, i) => ({ time: i * 300000, close: f(i), trades: 2 }));
    const cs = mk(300, i => 100 + i), btc = mk(300, i => 50 + i);
    const seen = [];
    const corr = (a, b) => { seen.push([a.length, b.length]); return 87.5; };
    assert.deepEqual(C.stats24(cs, btc, corr, false), { trades: 288 * 2, corr: 87.5 });
    assert.deepEqual(seen, [[288, 288]]);
    // Bybit: угод у свічках немає → null; BTC сам із собою — 100
    assert.deepEqual(C.stats24(cs.map(({ trades, ...c }) => c), btc, corr, false).trades, null);
    assert.deepEqual(C.stats24(btc, btc, corr, true), { trades: 576, corr: 100 });
    assert.deepEqual(C.stats24([], btc, corr, false), { trades: null, corr: null });
    assert.deepEqual(C.stats24(cs, null, corr, false).corr, null);
});

test('a locked workspace keeps its lock through normalisation', () => {
    assert.equal(C.normalizeSpace({ locked: true }, 0).locked, true);
    assert.equal(C.normalizeSpace({}, 0).locked, false);
});

test('13 timeframes: exchange intervals, REST for one hour and older, taker buys summed from the stream', () => {
    assert.equal(Object.keys(C.TFS).length, 13);
    assert.match(C.klineUrl('bybit', 'BTCUSDT', '2h', 60), /interval=120&/);
    assert.match(C.klineUrl('binance', 'BTCUSDT', '1M', 60), /interval=1M&/);
    assert.match(C.klineUrl('bybit', 'BTCUSDT', '1w', 60), /interval=W&/);
    assert.equal(C.isHtf('30m'), false); assert.equal(C.isHtf('2h'), true); assert.equal(C.isHtf('1M'), true);
    const cs = Array.from({ length: 6 }, (_, i) => ({ time: i * 60000, open: 1, high: 1, low: 1, close: 1, vol: 1, quote: 10, buy: i }));
    assert.deepEqual(C.candlesFor(cs, '3m', M.aggregate).map(c => c.buy), [3, 12]);
    assert.equal(C.parseKlines('binance', [[0, 1, 1, 1, 1, 1, 0, 10, 3, 1, 6]])[0].buy, 6);
    assert.equal('buy' in C.parseKlines('bybit', { retCode: 0, result: { list: [[0, 1, 1, 1, 1, 1, 10]] } })[0], false);
});
