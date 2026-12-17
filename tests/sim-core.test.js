// Юніт-тести симулятора: node --test tests/
const test = require('node:test');
const assert = require('node:assert/strict');
const S = require('../js/sim/sim-core.js');

const MIN = 60000, T0 = Date.UTC(2026, 10, 1);
const px = i => 100 + (i >= 200 ? (i - 199) * 0.2 : 0);
const cs = Array.from({ length: 300 }, (_, i) => ({ time: T0 + i * MIN, open: px(i - 1), high: px(i) + 0.1, low: Math.min(px(i - 1), px(i)) - 0.1, close: px(i), vol: 1, quote: 100 }));

test('klineUrl ends at the window end, rejects bad input', () => {
    assert.match(S.klineUrl('binance', 'BTCUSDT', '5m', 1234.7), /interval=5m&limit=1000&endTime=1234$/);
    assert.match(S.klineUrl('bybit', 'BTCUSDT', '1d', 99), /interval=D&limit=1000&end=99$/);
    assert.equal(S.klineUrl('binance', 'btc', '1m', 1), null);
    assert.equal(S.windowEnd(T0, '1m', T0 + 1e12), T0 + 880 * MIN);
    assert.equal(S.windowEnd(T0, '1m', T0 + 10 * MIN), T0 + 10 * MIN, 'не далі ніж зараз');
});

test('session starts just before the start time; the future stays hidden', () => {
    const s = S.session(cs, T0 + 150 * MIN);
    assert.equal(S.current(s).time, T0 + 149 * MIN);
    assert.equal(S.visible(s).length, 150);
    const s2 = S.step(s, 5);
    assert.equal(S.visible(s2).length, 155);
    assert.equal(S.step(s2, -100).cursor, s.start, 'назад — не раніше старту');
    assert.equal(S.step(s, 1e6).cursor, 299); assert.ok(S.atEnd(S.step(s, 1e6)));
});

test('paper trades: take, stop and manual close with P&L in %', () => {
    let s = S.session(cs, T0 + 199 * MIN);
    s = S.open(s, 'long', 1, 2);
    assert.equal(s.pos.entry, 100);
    assert.equal(S.open(s, 'short').pos.side, 'long', 'одна позиція за раз');
    s = S.step(s, 5);                                   // ціна росте на 0.2 за свічку; тейк +2% = 102 — на 10-й свічці
    assert.ok(s.pos); assert.ok(S.openPnl(s) > 0);
    s = S.step(s, 6);
    assert.equal(s.pos, null);
    assert.equal(s.trades[0].why, 'тейк'); assert.ok(Math.abs(s.trades[0].pnl - 2) < 1e-9);
    s = S.close(S.open(s, 'short'));
    assert.equal(s.trades[1].why, 'вручну'); assert.equal(Math.abs(s.trades[1].pnl), 0);
    let t = S.open(S.session(cs, T0 + 260 * MIN), 'short', 0.1);
    t = S.step(t, 1);
    assert.equal(t.trades[0].why, 'стоп'); assert.ok(Math.abs(t.trades[0].pnl + 0.1) < 1e-9);
    const st = S.stats([...s.trades, ...t.trades]);
    assert.equal(st.n, 3); assert.equal(st.wins, 1); assert.ok(Math.abs(st.total - 1.9) < 1e-9);
});
