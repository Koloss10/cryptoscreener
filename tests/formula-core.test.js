// Свої формули індикаторів: node --test tests/formula-core.test.js
const { test } = require('node:test');
const assert = require('node:assert/strict');
const F = require('../js/charts/formula-core.js');
const I = require('../js/charts/indicators-core.js');

const L = require('../js/charts/formula-lib.js');

const cs = Array.from({ length: 60 }, (_, i) => { const close = 100 + Math.sin(i / 3) * 5 + i / 10; return { time: i * 60000, open: close - 1, high: close + 2, low: close - 3, close, vol: 10 + (i % 7) }; });
const run = (t, c = cs) => F.evaluate(F.parse(t), c, I);
const last = t => run(t).at(-1), C = cs.at(-1);
const near = (a, b) => assert.ok(Math.abs(a - b) < 1e-9, `${a} ≠ ${b}`);

test('порядок дій, дужки, унарний мінус, регістр', () => {
    for (const [t, v] of [['2 + 3 * 4', 14], ['(2 + 3) * 4', 20], ['10 - 4 - 3', 3], ['12 / 3 / 2', 2], ['-2 * -3', 6], ['2 * -(1 + 1)', -4], ['.5 + 1.25', 1.75], ['3 > 2', 1], ['1 + 1 < 2', 0]]) near(last(t), v);
    near(last('-1 + 2'), 1);
    near(last('Close - OPEN'), 1); near(last('hl2'), C.close - 0.5); near(last('hlc3'), C.close - 1 / 3); near(last('volume'), C.vol);
});

test('функції збігаються з готовими індикаторами', () => {
    const cl = cs.map(c => c.close);
    assert.deepEqual(run('sma(close, 10)'), I.sma(cl, 10)); assert.deepEqual(run('ema(close, 9)'), I.ema(cl, 9)); assert.deepEqual(run('wma(close, 9)'), I.wma(cl, 9));
    assert.deepEqual(run('rsi(close, 14)'), I.rsi(cs, 14)); assert.deepEqual(run('atr(14)'), I.atr(cs, 14)); assert.deepEqual(run('vwap()'), I.vwap(cs));
    const m = I.macd(cs, 12, 26, 9).line, f = run('ema(close, 12) - ema(close, 26)');
    m.forEach((v, i) => (v === null ? assert.equal(f[i], null) : near(f[i], v)));
    const w = cl.slice(-20), mean = w.reduce((s, v) => s + v) / 20;
    near(last('stdev(close, 20)'), Math.sqrt(w.reduce((s, v) => s + (v - mean) ** 2, 0) / 20));
    near(last('highest(high, 20)'), Math.max(...cs.slice(-20).map(c => c.high))); near(last('lowest(low, 20)'), Math.min(...cs.slice(-20).map(c => c.low)));
    near(last('prev(close, 3)'), cl.at(-4)); near(last('change(close, 3)'), cl.at(-1) - cl.at(-4));
    near(last('max(open, close) - min(open, close)'), 1); near(last('abs(0 - 4) + sqrt(9)'), 7);
});

test('де порахувати не можна — null, а не NaN чи нескінченність', () => {
    assert.equal(last('close / 0'), null); assert.equal(last('sqrt(0 - 1)'), null);
    assert.equal(run('sma(close, 10)')[8], null); assert.equal(run('rsi(sma(close, 10), 5)')[13], null); assert.ok(run('rsi(sma(close, 10), 5)')[14] !== null);
    assert.deepEqual(run('ema(close, 5)', []), []);
    const ma = I.sma(cs.map(c => c.close), 10), r = run('rsi(sma(close, 10), 5)');
    assert.equal(r.length, cs.length); near(r.at(-1), I.rsi(ma.slice(9).map(close => ({ close })), 5).at(-1));
    assert.equal(run('prev(close, 2)')[1], null); assert.equal(run('highest(high, 5)')[3], null);
});

test('помилки пояснюються, код виконати не можна', () => {
    for (const [t, re] of [['', /порожня/], ['sma(close, 10', /бракує «\)»/], ['sma(close)', /бракує «,»/], ['sma(close, 0)', /період/], ['sma(close, 2.5)', /період/], ['sma(close, 401)', /період/], ['sma(close, close)', /період/],
        ['close +', /обривається/], ['close close', /зайве/], ['* 2', /зайвий знак/], ['alert(1)', /невідоме слово «alert»/], ['constructor', /невідоме/], ['__proto__', /символ/], ['close; 1', /символ «;»/], ['close["x"]', /символ «\[»/], ['1'.repeat(201), /довша/]]) assert.match(F.check(t), re, t);
    assert.equal(F.check(' close '), '');
});

test('індикатор: лінія на графіку чи панель, межа двох панелей, помилка у підписі', () => {
    const s = I.normalize({ rsi: { on: true }, own1: { on: true, text: 'close - open' }, own2: { on: true, text: 'highest(high, 5)', where: 'overlay' } });
    assert.deepEqual(I.activePanes(s), ['rsi', 'own1']);
    const r = I.compute(cs, s);
    assert.deepEqual(r.overlays.map(o => o.label), ['highest(high, 5)']); near(r.panes[1].lines[0].values.at(-1), 1);
    const full = I.normalize({ rsi: { on: true }, atr: { on: true }, own1: { on: true, text: 'close', where: 'pane' }, own2: { on: true, text: 'close', where: 'overlay' } });
    assert.equal(full.own1.on, false); assert.equal(full.own2.on, true);
    const bad = I.compute(cs, { own1: { on: true, text: 'foo(' } }).panes[0];
    assert.match(bad.label, /Формула 1: невідоме слово «foo»/); assert.equal(I.paneRange(bad, 0, 60), null);
    assert.deepEqual(I.normalize({ own1: { on: true, text: 5, where: 'x' } }).own1, { on: true, text: '', where: 'pane' });
});

test('нові функції: сума, ROC, перетин, умова, готові індикатори', () => {
    const cl = cs.map(c => c.close);
    near(last('sum(close, 3)'), cl.slice(-3).reduce((a, b) => a + b)); near(last('roc(close, 5)'), (cl.at(-1) / cl.at(-6) - 1) * 100);
    near(last('when(3 > 2, 5, 7)'), 5); near(last('when(3 < 2, 5, 7)'), 7);
    const up = run('crossup(close, sma(close, 10))'), ma = I.sma(cl, 10), at = up.indexOf(1);
    assert.ok(at > 0 && cl[at] > ma[at] && cl[at - 1] <= ma[at - 1]); assert.equal(run('crossdown(close, sma(close, 10))')[at], 0);
    assert.deepEqual(run('cci(20)'), I.cci(cs, 20)); assert.deepEqual(run('adx(14)'), I.adx(cs, 14).adx); assert.deepEqual(run('mfi(14)'), I.mfi(cs, 14)); assert.deepEqual(run('obv()'), I.obv(cs));
});

test('готові індикатори рахуються, коди обмінюються туди й назад', () => {
    const long = Array.from({ length: 200 }, (_, i) => ({ ...cs[i % 60], time: i * 60000 }));
    assert.equal(new Set(L.TEMPLATES.map(t => t.name)).size, L.TEMPLATES.length);
    for (const t of L.TEMPLATES) {
        assert.equal(F.check(t.text), '', t.name); assert.ok(run(t.text, long).slice(-30).some(Number.isFinite), t.name);
        assert.deepEqual(L.decode(L.encode(t)), { where: t.where, text: t.text });
    }
    assert.deepEqual(L.decode(' close - open '), { where: 'pane', text: 'close - open' });
    assert.throws(() => L.decode('scope1|x|close'), /пошкоджено/); assert.throws(() => L.decode('scope1|pane|alert(1)'), /невідоме слово/); assert.throws(() => L.decode(''), /порожня/);
});
