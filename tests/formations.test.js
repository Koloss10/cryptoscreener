// Юніт-тести формацій: node --test tests/
const test = require('node:test');
const assert = require('node:assert/strict');
const F = require('../js/formations/formations.js');

const MIN = 60000;
const T0 = 1_700_000_000_000 - (1_700_000_000_000 % MIN);
// 1m-свічка: i — номер хвилини від T0
const bar = (i, { o, h, l, c, q = 1000 }) => ({ time: T0 + i * MIN, open: o, high: h, low: l, close: c, vol: q / c, quote: q });
const flat = (n, from = 0, price = 100) => Array.from({ length: n }, (_, k) => bar(from + k, { o: price, h: price + 0.2, l: price - 0.2, c: price }));
// «формується» свічка в кінці масиву — детектор її не бачить
const forming = i => bar(i, { o: 100, h: 100.1, l: 99.9, c: 100 });
const types = sigs => sigs.map(s => s.type + ':' + s.side);

test('breakout above the 60-candle high with volume gives a long with stop under the level and 2R take', () => {
    const cs = [...flat(70), bar(70, { o: 100, h: 101.1, l: 100, c: 101, q: 5000 }), forming(71)];
    const s = F.detect('AAAUSDT', cs, { walls: [] }).find(x => x.type === 'breakout');
    assert.equal(s.side, 'long');
    assert.equal(s.entry, 101);
    assert.ok(s.stop < 100.2 && s.stop > 99.5, 'stop sits just under the broken level 100.2: ' + s.stop);
    assert.ok(Math.abs((s.take - s.entry) - 2 * (s.entry - s.stop)) < 1e-9);
    assert.equal(s.time, T0 + 70 * MIN);
    assert.equal(s.id, `AAAUSDT|breakout|long|${T0 + 70 * MIN}`);
});

test('breakout needs volume confirmation', () => {
    const cs = [...flat(70), bar(70, { o: 100, h: 101.1, l: 100, c: 101, q: 1000 }), forming(71)];
    assert.ok(!types(F.detect('AAAUSDT', cs, { walls: [] })).includes('breakout:long'));
});

test('breakout below the 60-candle low is a short (mirror)', () => {
    const cs = [...flat(70), bar(70, { o: 100, h: 100, l: 98.9, c: 99, q: 5000 }), forming(71)];
    const s = F.detect('AAAUSDT', cs, { walls: [] }).find(x => x.type === 'breakout');
    assert.equal(s.side, 'short');
    assert.ok(s.stop > 99.8 && s.stop < 100.5);
    assert.ok(s.take < s.entry);
});

test('only closed candles are analysed: the forming candle never produces a signal', () => {
    const cs = [...flat(70), bar(70, { o: 100, h: 101.1, l: 100, c: 101, q: 5000 })];    // пробій — остання, ще не закрита
    assert.deepEqual(F.detect('AAAUSDT', cs, { walls: [] }), []);
});

test('too little history gives no signals', () => {
    assert.deepEqual(F.detect('AAAUSDT', flat(30), { walls: [] }), []);
});

test('retest of a broken level that holds and bounces gives a long', () => {
    const cs = [...flat(62),
        bar(62, { o: 100, h: 101.1, l: 100, c: 101, q: 5000 }),                              // пробій рівня 100.2
        bar(63, { o: 101, h: 101.6, l: 100.7, c: 101.4 }), bar(64, { o: 101.4, h: 101.7, l: 100.9, c: 101.2 }),
        bar(65, { o: 101.2, h: 101.4, l: 100.6, c: 100.9 }),
        bar(66, { o: 100.3, h: 100.9, l: 100.19, c: 100.8 }),                                 // повернення до рівня й відскок
        forming(67)];
    const s = F.detect('AAAUSDT', cs, { walls: [] }).find(x => x.type === 'retest');
    assert.equal(s.side, 'long');
    assert.equal(s.entry, 100.8);
    assert.ok(s.stop < 100.19);
});

test('no retest signal when the breakout failed (price closed back under the level)', () => {
    const cs = [...flat(62),
        bar(62, { o: 100, h: 101.1, l: 100, c: 101, q: 5000 }),
        bar(63, { o: 101, h: 101, l: 99.4, c: 99.5 }),                                       // провал під рівень
        bar(64, { o: 99.5, h: 100.4, l: 99.5, c: 100.3 }),
        bar(65, { o: 100.3, h: 100.9, l: 100.19, c: 100.8 }),
        forming(66)];
    assert.ok(!F.detect('AAAUSDT', cs, { walls: [] }).some(x => x.type === 'retest'));
});

test('volume surge with a strong move continues in the direction of the move', () => {
    const up = [100.25, 100.5, 100.75, 101, 101.25];
    const cs = [...flat(70), ...up.map((c, k) => bar(70 + k, { o: c - 0.25, h: c + 0.05, l: c - 0.3, c, q: 5000 })), forming(75)];
    const s = F.detect('AAAUSDT', cs, { walls: [] }).find(x => x.type === 'surge');
    assert.equal(s.side, 'long');
    assert.ok(s.take > s.entry && s.stop < s.entry);
});

test('density bounce: a candle touches a standing bid wall and closes back up', () => {
    const cs = [...flat(70), bar(70, { o: 99.6, h: 100, l: 99.45, c: 99.9 }), forming(71)];
    const wall = { side: 'bid', price: 99.5, usd: 5e5, ageMs: 120000 };
    const s = F.detect('AAAUSDT', cs, { walls: [wall] }).find(x => x.type === 'bounce');
    assert.equal(s.side, 'long');
    assert.ok(s.stop < 99.5);
    assert.equal(s.level, 99.5);
});

test('density bounce ignores young walls and walls far from the price', () => {
    const cs = [...flat(70), bar(70, { o: 99.6, h: 100, l: 99.45, c: 99.9 }), forming(71)];
    const young = { side: 'bid', price: 99.5, usd: 5e5, ageMs: 10000 };
    const far = { side: 'bid', price: 97, usd: 5e5, ageMs: 120000 };
    assert.ok(!F.detect('AAAUSDT', cs, { walls: [young, far] }).some(x => x.type === 'bounce'));
});

test('update adds new signals, dedupes by id and applies a per-type cooldown', () => {
    const sig = (i, side = 'long') => ({ id: `AAAUSDT|breakout|${side}|${T0 + i * MIN}`, symbol: 'AAAUSDT', type: 'breakout', side, time: T0 + i * MIN, entry: 100, stop: 99, take: 102, status: 'open' });
    let s = F.addSignals({ signals: [] }, [sig(70)]);
    assert.equal(s.signals.length, 1);
    assert.equal(F.addSignals(s, [sig(70)]).signals.length, 1);                              // той самий id
    assert.equal(F.addSignals(s, [sig(75)]).signals.length, 1);                              // у межах cooldown
    assert.equal(F.addSignals(s, [sig(75, 'short')]).signals.length, 2);                     // інший бік
    assert.equal(F.addSignals(s, [sig(70 + 31)]).signals.length, 2);                         // після cooldown
    assert.equal(s.signals.length, 1);                                                       // вхідний стан не змінено
});

const open = (side = 'long') => ({ id: 'x', symbol: 'AAAUSDT', type: 'breakout', side, time: T0, entry: 100, stop: 99, take: 102, status: 'open' });
const after = (...cs) => cs.map((c, k) => bar(1 + k, c));

test('evaluate: take hit first is a win worth +2R', () => {
    const r = F.evaluate(open(), after({ o: 100, h: 100.5, l: 99.8, c: 100.3 }, { o: 100.3, h: 102.2, l: 100.2, c: 102 }), T0 + 5 * MIN);
    assert.equal(r.status, 'win'); assert.equal(r.r, 2);
});

test('evaluate: stop hit is a loss of -1R; short side mirrors', () => {
    assert.deepEqual(F.evaluate(open(), after({ o: 100, h: 100.2, l: 98.9, c: 99 }), T0 + 5 * MIN).r, -1);
    const sh = { ...open('short'), stop: 101, take: 98 };
    assert.equal(F.evaluate(sh, after({ o: 100, h: 100.4, l: 97.9, c: 98 }), T0 + 5 * MIN).status, 'win');
});

test('evaluate: a candle that touches both stop and take counts as a loss (conservative)', () => {
    const r = F.evaluate(open(), after({ o: 100, h: 102.5, l: 98.5, c: 100 }), T0 + 5 * MIN);
    assert.equal(r.status, 'loss');
});

test('evaluate: stays open until the time limit, then expires with the signed result', () => {
    const calm = after({ o: 100, h: 100.4, l: 99.7, c: 100.2 });
    assert.equal(F.evaluate(open(), calm, T0 + 30 * MIN).status, 'open');
    const r = F.evaluate(open(), [...calm, ...Array.from({ length: 70 }, (_, k) => bar(2 + k, { o: 100.5, h: 100.8, l: 100.1, c: 100.5 }))], T0 + 80 * MIN);
    assert.equal(r.status, 'expired');
    assert.ok(Math.abs(r.r - 0.5) < 1e-9);                                                   // (100.5−100)/1
});

test('evaluate: when candles no longer cover the signal the result is unknown, not invented', () => {
    const late = [bar(200, { o: 100, h: 100.2, l: 99.9, c: 100 })];
    assert.equal(F.evaluate(open(), late, T0 + 300 * MIN).status, 'unknown');
    assert.equal(F.evaluate(open(), late, T0 + 10 * MIN).status, 'open');                    // ще в межах часу — просто чекаємо
});

test('stats: winrate and average R per type within a time window; unknown and open are excluded from winrate', () => {
    const mk = (type, status, r, ageMin) => ({ type, status, r, time: T0 - ageMin * MIN });
    const all = [mk('breakout', 'win', 2, 10), mk('breakout', 'loss', -1, 20), mk('breakout', 'loss', -1, 30),
        mk('breakout', 'open', null, 1), mk('breakout', 'unknown', null, 50), mk('surge', 'win', 2, 3000)];
    const day = F.stats(all, 24 * 60 * MIN, T0);
    assert.equal(day.breakout.wins, 1); assert.equal(day.breakout.losses, 2); assert.equal(day.breakout.open, 1);
    assert.ok(Math.abs(day.breakout.winrate - 100 / 3) < 1e-9);
    assert.ok(Math.abs(day.breakout.avgR - 0) < 1e-9);                                        // (2−1−1)/3
    assert.equal(day.surge, undefined);                                                       // 3000 хв > 24 год
    assert.equal(F.stats(all, Infinity, T0).surge.wins, 1);
});

test('evaluate: a device that slept does not invent a result (adjacent candles, then the clock jumps)', () => {
    const early = Array.from({ length: 10 }, (_, k) => bar(1 + k, { o: 100, h: 100.4, l: 99.7, c: 100.2 }));   // 10 хв суцільних свічок
    const r = F.evaluate(open(), early, T0 + 90 * MIN);
    assert.equal(r.status, 'unknown');
    assert.equal(r.r, null);
    assert.equal(F.evaluate(open(), early, T0 + 30 * MIN).status, 'open');                    // у межах часу — просто чекаємо
});

test('evaluate: a gap in the middle of the data blocks both closing and invented expiry', () => {
    const withGap = [...Array.from({ length: 10 }, (_, k) => bar(1 + k, { o: 100, h: 100.4, l: 99.7, c: 100.2 })),
        ...Array.from({ length: 20 }, (_, k) => bar(50 + k, { o: 100, h: 100.4, l: 99.7, c: 100.2 }))];
    assert.equal(F.evaluate(open(), withGap, T0 + 90 * MIN).status, 'unknown');
    assert.equal(F.evaluate(open(), withGap, T0 + 40 * MIN).status, 'open');
});

test('isFresh: stale candles (after sleep) are not analysed', () => {
    const cs = [bar(100, { o: 1, h: 1, l: 1, c: 1 })];
    assert.equal(F.isFresh(cs, T0 + 100 * MIN + 2 * MIN), true);
    assert.equal(F.isFresh(cs, T0 + 100 * MIN + 10 * MIN), false);
    assert.equal(F.isFresh([], T0), false);
});

test('freshWalls keeps only walls refreshed in the last 3 minutes', () => {
    const now = 10 * MIN;
    const walls = [{ id: 'new', updatedAt: now - 60000 }, { id: 'old', updatedAt: now - 5 * MIN }, { id: 'never' }];
    assert.deepEqual(F.freshWalls(walls, now).map(w => w.id), ['new']);
    assert.deepEqual(F.freshWalls(undefined, now), []);
});

test('stats: net R subtracts the round-trip fee measured in R (fee% / risk%)', () => {
    const s = (r, riskPct) => ({ type: 'breakout', status: r > 0 ? 'win' : 'loss', r, time: T0, entry: 100, stop: 100 - riskPct });
    const st = F.stats([s(2, 0.2), s(-1, 0.2)], Infinity, T0, 0.1).breakout;
    // комісія 0.1% при ризику 0.2% = 0.5R на угоду → (1.5 + (−1.5)) / 2 = 0
    assert.ok(Math.abs(st.avgR - 0.5) < 1e-9);
    assert.ok(Math.abs(st.avgNetR - 0) < 1e-9);
});

// ---- Девʼять нових формацій і стилі ----
// Свічки за шляхом закриттів: open = попереднє закриття, тіні по 0.05
const walk = (closes, from, start) => {
    let prev = start;
    return closes.map((c, k) => { const b = bar(from + k, { o: prev, h: Math.max(prev, c) + 0.05, l: Math.min(prev, c) - 0.05, c }); prev = c; return b; });
};
const line = (a, b, steps) => Array.from({ length: steps }, (_, k) => a + (b - a) * (k + 1) / steps);
const find = (cs, type) => F.detect('XUSDT', cs, { walls: [] }).filter(s => s.type === type).map(s => s.side);

test('16 types and 3 styles are named', () => {
    assert.equal(Object.keys(F.NAMES).length, 16);
    assert.deepEqual(F.EXPERIMENTAL, ['trend', 'knife', 'smc']);
    assert.deepEqual(Object.keys(F.STYLES), ['scalp', 'mid', 'long']);
});

test('fakeout: a close above the high that returns back inside is a short', () => {
    const cs = [...flat(70), bar(70, { o: 100, h: 100.7, l: 100, c: 100.6 }), bar(71, { o: 100.6, h: 100.65, l: 99.95, c: 100 }), forming(72)];
    assert.deepEqual(find(cs, 'fakeout'), ['short']);
    assert.deepEqual(find([...flat(72), forming(72)], 'fakeout'), []);
});

test('range: a narrow 30-candle box broken with volume is a long, stop in the middle of the box', () => {
    const cs = [...flat(70), bar(70, { o: 100.1, h: 100.6, l: 100.1, c: 100.5, q: 5000 }), forming(71)];
    const s = F.detect('XUSDT', cs, { walls: [] }).find(x => x.type === 'range');
    assert.equal(s.side, 'long'); assert.equal(s.stop, 100);
});

test('impulse: three strong candles in a row', () => {
    const cs = [...flat(70), ...walk([100.5, 101, 101.5], 70, 100), forming(73)];
    assert.deepEqual(find(cs, 'impulse'), ['long']);
    const down = [...flat(70), ...walk([99.5, 99, 98.5], 70, 100), forming(73)];
    assert.deepEqual(find(down, 'impulse'), ['short']);
});

test('break of structure: lower highs, then a close above the last high is a long', () => {
    const closes = [...line(100, 101, 4), ...line(101, 99.8, 4), ...line(99.8, 100.6, 4), ...line(100.6, 99.6, 4), ...line(99.6, 100.5, 4), 100.8];
    const cs = [...flat(50), ...walk(closes, 50, 100), forming(50 + closes.length)];
    assert.deepEqual(find(cs, 'bos'), ['long']);
});

test('double top: a second touch of the high rejected by a red candle is a short', () => {
    const closes = [...line(100, 101, 5), ...line(101, 100.3, 5), ...Array(4).fill(100.3), ...line(100.3, 100.95, 4)];
    const cs = [...flat(50), ...walk(closes, 50, 100)];
    const n = 50 + closes.length;
    cs.push(bar(n, { o: 100.95, h: 101.05, l: 100.65, c: 100.7 }), forming(n + 1));
    assert.deepEqual(find(cs, 'double'), ['short']);
});

test('engulfing at the bottom of the window is a long', () => {
    const cs = [...flat(70), bar(70, { o: 100, h: 100.02, l: 99.75, c: 99.8 }), bar(71, { o: 99.78, h: 100.3, l: 99.7, c: 100.25 }), forming(72)];
    assert.deepEqual(find(cs, 'engulf'), ['long']);
});

test('pin bar: a long lower wick at the low is a long, a small wick is not', () => {
    const cs = [...flat(70), bar(70, { o: 100, h: 100.1, l: 99, c: 100.05 }), forming(71)];
    assert.deepEqual(find(cs, 'pin'), ['long']);
    assert.deepEqual(find([...flat(70), bar(70, { o: 100, h: 100.1, l: 99.9, c: 100.05 }), forming(71)], 'pin'), []);
});

test('squeeze: rising lows into a flat top, then a close above it is a long', () => {
    const box = Array.from({ length: 20 }, (_, k) => { const l = 98.5 + k * 0.09; return bar(50 + k, { o: (l + 100.5) / 2, h: 100.5, l, c: (l + 100.5) / 2 }); });
    const cs = [...flat(50), ...box, bar(70, { o: 100.4, h: 100.9, l: 100.3, c: 100.8 }), forming(71)];
    assert.deepEqual(find(cs, 'squeeze'), ['long']);
});

test('EMA 20 pullback in an uptrend is a long', () => {
    const closes = Array.from({ length: 70 }, (_, k) => 100 + 0.05 * (k + 1));
    const cs = walk(closes, 0, 100);
    const p = closes[closes.length - 1];
    cs.push(bar(70, { o: p, h: p + 0.1, l: p - 1, c: p + 0.05 }), forming(71));
    assert.deepEqual(find(cs, 'ema'), ['long']);
});

test('ctx.types limits the search; plain flat data gives nothing', () => {
    const cs = [...flat(70), bar(70, { o: 100, h: 101.1, l: 100, c: 101, q: 5000 }), forming(71)];
    assert.deepEqual(F.detect('XUSDT', cs, { walls: [], types: ['breakout'] }).map(s => s.type), ['breakout']);
    assert.deepEqual(F.detect('XUSDT', [...flat(80), forming(80)], { walls: [] }), []);
});

test('mid style: signals on 5m candles carry the style, their own id and a 5× longer horizon', () => {
    const FIVE = 5 * MIN;
    const b5 = (i, o) => ({ ...bar(0, o), time: T0 + i * FIVE });
    const cs = [...Array.from({ length: 70 }, (_, k) => b5(k, { o: 100, h: 100.2, l: 99.8, c: 100 })), b5(70, { o: 100, h: 101.1, l: 100, c: 101, q: 5000 }), b5(71, { o: 101, h: 101, l: 101, c: 101 })];
    const s = F.detect('XUSDT', cs, { walls: [{ side: 'bid', price: 100, ageMs: 1e6 }], style: 'mid' }).find(x => x.type === 'breakout');
    assert.equal(s.style, 'mid'); assert.ok(s.id.endsWith('|mid'));
    assert.ok(!F.detect('XUSDT', cs, { walls: [{ side: 'bid', price: 100.9, ageMs: 1e6 }], style: 'mid' }).some(x => x.type === 'bounce'), 'плотності — лише для скальпінгу');
    // через 70 хв (14 свічок по 5m) ще не «закінчився час», як було б на 1m
    const after = Array.from({ length: 14 }, (_, k) => b5(71 + k, { o: 101, h: 101.05, l: 100.95, c: 101 }));
    assert.equal(F.evaluate(s, after, s.time + 70 * MIN).status, 'open');
    // 1m- і 5m-сигнали одного типу не глушать одне одного
    const one = { ...s, style: undefined, id: 'x1' };
    assert.equal(F.addSignals({ signals: [one] }, [s]).signals.length, 2);
});

test('charts highlight knows every formation type', () => {
    const C = require('../js/charts/charts-core.js');
    for (const k of Object.keys(F.NAMES)) assert.equal(C.FORMATIONS[k], F.NAMES[k], k);
});

// ---- Експериментальні: похила лінія, падаючий ніж, Smart Money ----
// Дзеркало відносно 100: вершини стають днами
const mirror = cs => cs.map(c => ({ ...c, open: 200 - c.open, high: 200 - c.low, low: 200 - c.high, close: 200 - c.close }));
// Спадні вершини 101, 100.7, 100.4 (через 14 свічок), далі свічка last
const slope = last => {
    const closes = [...line(100, 101, 7), ...line(101, 99.8, 7), ...line(99.8, 100.7, 7), ...line(100.7, 99.5, 7), ...line(99.5, 100.4, 7), ...line(100.4, 99.4, 7)];
    const n = 40 + closes.length;
    return [...flat(40), ...walk(closes, 40, 100), bar(n, last), forming(n + 1)];
};

test('trend: a close above a falling line with three touches and volume is a long; the mirror is a short', () => {
    const cs = slope({ o: 99.4, h: 100.75, l: 99.4, c: 100.7, q: 5000 });
    assert.deepEqual(find(cs, 'trend'), ['long']);
    const s = F.detect('XUSDT', cs, { walls: [] }).find(x => x.type === 'trend');
    assert.ok(s.level > 99.9 && s.level < 100.4, 'лінія продовжена до свічки пробою: ' + s.level);
    assert.deepEqual(find(mirror(cs), 'trend'), ['short']);
});

test('trend: no signal without volume, below the line, or when a candle had already closed beyond it', () => {
    assert.deepEqual(find(slope({ o: 99.4, h: 100.75, l: 99.4, c: 100.7, q: 1000 }), 'trend'), []);
    assert.deepEqual(find(slope({ o: 99.4, h: 100, l: 99.4, c: 99.9, q: 5000 }), 'trend'), []);
    const early = slope({ o: 99.4, h: 100.75, l: 99.4, c: 100.7, q: 5000 });
    const k = early.length - 5;
    early[k] = { ...early[k], close: 101.5, high: 101.6 };
    assert.deepEqual(find(early, 'trend'), []);
});

test('knife: a sharp fall and a candle closing above the previous high is a long; a calm fall is not', () => {
    const cs = [...flat(62), ...walk(line(100, 98, 5), 62, 100), bar(67, { o: 98, h: 98.6, l: 97.9, c: 98.55 }), forming(68)];
    assert.deepEqual(find(cs, 'knife'), ['long']);
    assert.deepEqual(find(mirror(cs), 'knife'), ['short']);
    const calm = [...flat(62), ...walk(line(100, 99.5, 5), 62, 100), bar(67, { o: 99.5, h: 99.8, l: 99.45, c: 99.75 }), forming(68)];
    assert.deepEqual(find(calm, 'knife'), []);
});

test('smc: a sweep of the previous low, then a close above the last high is a long; without the sweep it is not', () => {
    const base = [...line(100, 99, 6), ...line(99, 100, 6), ...line(100, 99.2, 5)];
    const make = low => { const w = walk(base, 50, 100), n = 50 + base.length;
        return [...flat(50), ...w, bar(n, { o: 99.2, h: 99.5, l: low, c: 99.4 }), ...walk([99.7, 99.9, 100.4], n + 1, 99.4), forming(n + 4)]; };
    assert.deepEqual(find(make(98.7), 'smc'), ['long']);
    assert.deepEqual(find(mirror(make(98.7)), 'smc'), ['short']);
    assert.deepEqual(find(make(99.1), 'smc'), []);
});
