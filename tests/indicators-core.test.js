const test = require('node:test');
const assert = require('node:assert');
const I = require('../js/charts/indicators-core.js');

const mk = closes => closes.map((c, i) => ({ time: i * 60000, open: c, high: c + 1, low: c - 1, close: c, volume: 10 }));
const near = (a, b, eps = 1e-6) => assert.ok(Math.abs(a - b) < eps, `${a} ≈ ${b}`);

test('normalize: defaults, clamped periods, unknown keys dropped, at most two panes', () => {
    const s = I.normalize({ sma: { on: 1, period: 9999 }, ema: { on: true, period: 'x' }, rsi: { on: true }, macd: { on: true, fast: 30, slow: 10 }, atr: { on: true }, evil: { on: true } });
    assert.deepStrictEqual(s.sma, { on: true, period: 400 });
    assert.deepStrictEqual(s.ema, { on: true, period: 50 });
    assert.strictEqual(s.evil, undefined);
    assert.strictEqual(s.rsi.on, true);
    assert.strictEqual(s.macd.on, true);
    assert.ok(s.macd.slow > s.macd.fast);
    assert.strictEqual(s.atr.on, false, 'third pane is switched off');
    assert.deepStrictEqual(I.activePanes(s), ['rsi', 'macd']);
    assert.deepStrictEqual(I.normalize(null).bb, { on: false, period: 20, mult: 2 });
});

test('sma and ema', () => {
    const v = [1, 2, 3, 4, 5];
    assert.deepStrictEqual(I.sma(v, 3), [null, null, 2, 3, 4]);
    const e = I.ema(v, 3);
    assert.deepStrictEqual(e.slice(0, 2), [null, null]);
    near(e[2], 2); near(e[3], 3); near(e[4], 4);
});

test('bollinger: flat prices give zero width', () => {
    const b = I.bollinger(mk([5, 5, 5, 5]), 3, 2);
    assert.strictEqual(b.upper[1], null);
    near(b.upper[3], 5); near(b.lower[3], 5); near(b.mid[3], 5);
});

test('vwap resets each UTC day', () => {
    const c = [
        { time: 0, high: 11, low: 9, close: 10, volume: 1 },
        { time: 60000, high: 21, low: 19, close: 20, volume: 3 },
        { time: 86400000, high: 101, low: 99, close: 100, volume: 2 }
    ];
    const v = I.vwap(c);
    near(v[0], 10); near(v[1], 17.5); near(v[2], 100);
});

test('rsi: only rises → 100, only falls → 0, flat → 50', () => {
    assert.strictEqual(I.rsi(mk([1, 2, 3, 4, 5]), 3)[4], 100);
    assert.strictEqual(I.rsi(mk([5, 4, 3, 2, 1]), 3)[4], 0);
    assert.strictEqual(I.rsi(mk([3, 3, 3, 3]), 3)[3], 50);
    assert.strictEqual(I.rsi(mk([1, 2]), 3)[1], null);
});

test('macd line, signal and histogram line up', () => {
    const c = mk(Array.from({ length: 60 }, (_, i) => 100 + Math.sin(i / 4) * 5));
    const m = I.macd(c, 12, 26, 9);
    assert.strictEqual(m.line[24], null);
    assert.ok(Number.isFinite(m.line[25]));
    const k = m.signal.findIndex(x => x !== null);
    assert.strictEqual(k, 25 + 8);
    near(m.hist[40], m.line[40] - m.signal[40]);
});

test('atr counts gaps from the previous close', () => {
    const c = [{ high: 10, low: 9, close: 10 }, { high: 21, low: 20, close: 20 }, { high: 22, low: 21, close: 21 }];
    const a = I.atr(c, 2);
    near(a[1], (1 + 11) / 2);
    near(a[2], (6 * 1 + 2) / 2);
});

test('compute returns only enabled indicators; paneRange uses visible values', () => {
    const c = mk(Array.from({ length: 50 }, (_, i) => 100 + i));
    const r = I.compute(c, { sma: { on: true, period: 5 }, bb: { on: true }, rsi: { on: true }, macd: { on: true } });
    assert.deepStrictEqual(r.overlays.map(o => o.id), ['sma', 'bb']);
    assert.deepStrictEqual(r.panes.map(p => p.id), ['rsi', 'macd']);
    assert.strictEqual(r.overlays[0].lines[0].values.length, 50);
    assert.deepStrictEqual(I.paneRange(r.panes[0], 0, 50), { min: 0, max: 100 });
    const mr = I.paneRange(r.panes[1], 40, 50);
    assert.ok(mr.min <= 0 && mr.max > 0);
    assert.strictEqual(I.paneRange({ lines: [{ values: [null, null] }] }, 0, 2), null);
});
