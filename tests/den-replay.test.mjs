// Стратегії від плотності на історії стакана: node --test tests/den-replay.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import * as DN from '../supabase/functions/bot/den-live.mjs';
import { bookSnap } from '../supabase/functions/market/history.mjs';

const require = createRequire(import.meta.url);
const S = require('../js/trade/strat-core.js'), B = require('../js/trade/bos-core.js'), D = require('../js/density/density.js'), R = require('../js/trade/den-replay.js');
const ctx = { S, B, DN }, T0 = 29000000;

// Свічки: ціна px(i), розмах ±0.1
function candles(n, px) {
    const c = { t: [], o: [], h: [], l: [], c: [], v: [], q: [] };
    for (let i = 0; i < n; i++) { const o = px(i), cl = px(i + 1); c.t.push(T0 + i); c.o.push(o); c.c.push(cl); c.h.push(Math.max(o, cl) + 0.1); c.l.push(Math.min(o, cl) - 0.1); c.v.push(1); c.q.push(1000); }
    return c;
}
const book = (p, wall) => {
    const lv = dir => Array.from({ length: 60 }, (_, i) => [+(p + dir * 0.05 * (i + 1)).toFixed(2), 10]);
    const bk = { bids: lv(-1), asks: lv(1) };
    if (wall) { const side = wall.price < p ? bk.bids : bk.asks, x = side.find(l => l[0] === wall.price); if (x) x[1] = wall.qty; }
    return bk;
};
// Історія так, як її пише збирач; books(i) — справжня книга хвилини i
function snaps(n, books) {
    const m = new Map(); let track = [];
    for (let i = 0; i < n; i++) { const x = bookSnap(D, books(i), track, T0 + i); track = x.track; m.set(T0 + i, JSON.parse(JSON.stringify(x.snap))); }
    return m;
}

test('відтворений стакан дає той самий сигнал, що й справжній: відскок і пробій, усі профілі', () => {
    const seq = [3000, 3000, 2500, 1200, 500, 100, 10].map(q => book(100, { price: 99.9, qty: q })), n = seq.length, h = snaps(n, i => seq[i]);
    for (const p of S.PROFS) {
        const pb = S.profile('denBounce', { p }), pk = S.profile('denBreak', { p });
        let a = [], b = [];
        for (let i = 0; i < n; i++) {
            const re = R.bookOf(h.get(T0 + i)), strip = s => s && { dir: s.dir, stop: +s.stop.toFixed(6), rr: s.rr, level: s.level };
            assert.deepEqual(strip(DN.bounceSig(R, re, 100, pb)), strip(DN.bounceSig(D, seq[i], 100, pb)), `${p} відскок ${i}`);
            const x = DN.breakStep(R, re, 100, pk, a.filter(w => !R.unknown(re, w)), T0 + i), y = DN.breakStep(D, seq[i], 100, pk, b, T0 + i);
            a = x.list; b = y.list;
            assert.deepEqual(strip(x.sig), strip(y.sig), `${p} пробій ${i}`);
        }
    }
});

test('відскок: вхід за відкриттям наступної хвилини; заявка зникла — вихід', () => {
    const n = 160, c = candles(n, i => 100 + (i % 2) * 0.02), h = snaps(n, i => book(100, { price: 99.9, qty: i >= 130 && i < 134 ? 3000 : 10 }));
    const t = R.run(ctx, 'denBounce', c, h, { p: 'agro' });
    assert.equal(t.length, 1); assert.equal(t[0].dir, 1); assert.equal(t[0].t, T0 + 131, 'знімок хвилини 130 → вхід на 131');
    assert.equal(t[0].entry, c.o[131]); assert.equal(t[0].reason, 'wall'); assert.equal(t[0].tx, T0 + 135);
    assert.ok(t[0].ret < 0 && t[0].ret > -0.5);
});

test('без знімків угод немає; дірка в історії не вважається зникненням заявки', () => {
    const n = 160, c = candles(n, i => 100 + (i % 2) * 0.02);
    assert.deepEqual(R.run(ctx, 'denBounce', c, new Map(), { p: 'agro' }), []);
    const h = snaps(n, i => book(100, { price: 99.9, qty: i >= 130 ? 3000 : 10 }));
    for (let i = 133; i < 145; i++) h.delete(T0 + i);
    assert.ok(R.run(ctx, 'denBounce', c, h, { p: 'agro' }).every(x => x.reason !== 'wall'));
    assert.deepEqual(R.run(ctx, 'denBounce', c, h, { p: 'agro' }, T0 + 1000), [], 'поза вибраним часом не входить');
});

test('пробій: заявку продавця з’їли біля ціни — вхід угору', () => {
    const n = 160, c = candles(n, i => (i < 134 ? 100 : 100 + (i - 134) * 0.05)), h = snaps(n, i => book(100, { price: 100.1, qty: i < 130 ? 10 : i < 133 ? 3000 : 5 }));
    const t = R.run(ctx, 'denBreak', c, h, { p: 'agro' });
    assert.ok(t.length >= 1); assert.equal(t[0].dir, 1); assert.equal(t[0].t, T0 + 134);
});
