// Тести стратегії «Злам структури» (js/trade/bos-core.js): node --test tests/
const { test } = require('node:test');
const assert = require('node:assert/strict');
const B = require('../js/trade/bos-core.js');

// Свічки з ряду закриттів: open — посередині між попереднім і поточним закриттям, тіні ± w, обсяг v $ за хвилину
function series(closes, w = 0.5, v = 1e6) {
    const n = closes.length, c = { t: new Float64Array(n), o: new Float64Array(n), h: new Float64Array(n), l: new Float64Array(n), c: new Float64Array(n), v: new Float64Array(n) };
    closes.forEach((x, i) => {
        const o = i ? (closes[i - 1] + x) / 2 : x;
        c.t[i] = i; c.o[i] = o; c.c[i] = x; c.h[i] = Math.max(o, x) + w; c.l[i] = Math.min(o, x) - w; c.v[i] = v;
    });
    return c;
}
const T = { pivot: 10 };                              // короткі синтетичні ряди — вузьке вікно екстремуму
const ramp = (a, b, n) => Array.from({ length: n }, (_, k) => a + (b - a) * (k + 1) / n);

// Низхідна структура: вершини 103 → 102 → 101 (рівні 103,5 / 102,5 / 101,5), далі боковик біля 100 і ріст до 106
function longCase() {
    return [...ramp(98, 98, 20), ...ramp(98, 103, 20), ...ramp(103, 99, 40), ...ramp(99, 102, 40), ...ramp(102, 99, 40),
        ...ramp(99, 101, 40), ...ramp(101, 100, 40), ...ramp(100, 100, 160), ...ramp(100, 106, 10), ...ramp(106, 106, 60)];
}

test('natrSeries: ATR п\'ятихвилинних свічок у % від ціни', () => {
    const c = series(ramp(100, 100, 200), 0.5);
    const natr = B.natrSeries(c);
    assert.ok(isNaN(natr[60]));                       // ще немає 14 закритих 5-хв свічок
    assert.ok(Math.abs(natr[199] - 1) < 1e-9);        // діапазон 1 при ціні 100 → 1 %
});

test('cascade: рівні в бік угоди від найближчого, межа першого рівня, крок і кількість', () => {
    const o = B.DEFAULTS, lv = [101.5, 102.5, 103.5, 115, 98.5].map(p => ({ p }));
    assert.deepEqual(B.cascade(lv, 100, 1, 1, o), [101.5, 102.5, 103.5]);           // 115 далі 8 NATR від 103,5
    assert.deepEqual(B.cascade(lv, 100, 1, -1, o), null);                            // під ціною лише один рівень
    assert.equal(B.cascade(lv, 99, 1, 1, o), null);                                  // перший рівень далі 2 %
    assert.deepEqual(B.cascade(lv, 100, 1, 1, { ...o, maxLevels: 2 }), [101.5, 102.5]);
    assert.equal(B.cascade(lv, 100, 0.05, 1, o), null);                              // крок 1 > 8 × 0,05 %: лише один рівень
});

test('makeLevels: вершина стає рівнем, прокол закриттям у межах заколу прощається, далі — рівень знято', () => {
    const o = { ...B.DEFAULTS, pivot: 3 };
    const c = series([100, 101, 102, 103, 102, 101, 100, 100, 103.3, 100, 103.9], 0);
    c.h.set(c.c); c.l.set(c.c);
    const L = B.makeLevels(o);
    for (let i = 0; i < 8; i++) L.update(c, i, 1);
    assert.deepEqual(L.list.filter(x => x.up > 0).map(x => x.p), [103]);
    L.update(c, 8, 1);                                // 103,3 < 103 × (1 + 0,5 %) — прощаємо
    assert.equal(L.list.filter(x => x.up > 0).length, 1);
    L.update(c, 9, 1); L.update(c, 10, 1);            // 103,9 — пробито
    assert.equal(L.list.filter(x => x.up > 0).length, 0);
});

test('runSymbol: Long на підході до першого рівня каскаду, сітка тейків до верхнього рівня', () => {
    const tr = B.runSymbol(series(longCase()), T);
    assert.equal(tr.length, 1);
    const t = tr[0];
    assert.equal(t.dir, 1);
    assert.equal(t.levels, 3);
    assert.ok(Math.abs(t.target - 103.5) < 1e-9);
    assert.ok(t.entry < 101.5 && t.entry > 101);      // 0,3 NATR нижче рівня 101,5
    assert.equal(t.fills, 6);
    assert.ok(t.ret > 1, `ret ${t.ret}`);
});

test('runSymbol: Short — дзеркальний випадок', () => {
    const tr = B.runSymbol(series(longCase().map(x => 200 - x)), T);
    assert.equal(tr.length, 1);
    assert.equal(tr[0].dir, -1);
    assert.ok(Math.abs(tr[0].target - 96.5) < 1e-9);
    assert.ok(tr[0].ret > 1);
});

test('runSymbol: напрям «лише Long» не бере Short', () => {
    assert.equal(B.runSymbol(series(longCase().map(x => 200 - x)), { ...T, side: 'long' }).length, 0);
});

test('runSymbol: без заглядання вперед — входи на обрізаній історії ті самі', () => {
    const full = longCase();
    const a = B.runSymbol(series(full), T);
    const cut = B.runSymbol(series(full.slice(0, a[0].t + 2)), T);
    assert.equal(cut.length, 1);
    assert.equal(cut[0].t, a[0].t);
    assert.equal(cut[0].entry, a[0].entry);
});

test('runSymbol: фільтри обсягу й NATR', () => {
    assert.equal(B.runSymbol(series(longCase(), 0.5, 1e3), T).length, 0);        // обсяг за добу < 5 млн $
    assert.equal(B.runSymbol(series(longCase()), { ...T, minNatr: 5 }).length, 0);
});

// План угоди вручну для перевірки ведення
const P = (extra = {}) => ({ i: 0, dir: 1, entry: 100, stop: 98, target: 106, takes: [101, 102, 103, 104, 105, 106], level: 100.3, natr: 1, u: 1, ...extra });
const O = { ...B.DEFAULTS, takerPct: 0, makerPct: 0, slipPct: 0 };

test('manage: стоп — збиток на всю позицію', () => {
    const c = series([100, 99, 97.4]);
    const r = B.manage(c, P(), O);
    assert.equal(r.reason, 'stop');
    assert.ok(Math.abs(r.ret - -2) < 1e-9);
});

test('manage: у свічці зі стопом і тейком спершу стоп (песимістично)', () => {
    const c = series([100, 100], 3);
    assert.equal(B.manage(c, P(), O).reason, 'stop');
});

test('manage: після 2-го тейка стоп у беззбиток +0,05 %', () => {
    const c = series([100, 101.6, 100.5, 99], 0.5);    // тейки 101 і 102, далі повернення
    const r = B.manage(c, P({ fakeOff: true }), { ...O, fakeMin: -1 });
    assert.equal(r.fills, 2);
    assert.equal(r.reason, 'be');
    const share = 0.8 / 6;
    assert.ok(Math.abs(r.ret - (share * 1 + share * 2 + (1 - 2 * share) * 0.05)) < 1e-9);
});

test('manage: хибний пробій — вихід, якщо ціна в перші 10 хв повернулась за рівень на 1,5 NATR', () => {
    const c = series([100, 99.6, 98.7], 0.1);
    const r = B.manage(c, P({ stop: 95 }), O);
    assert.equal(r.reason, 'fake');
    assert.ok(Math.abs(r.ret - -1.3) < 1e-9);
});

test('manage: трейлінг 1,5 NATR вмикається після ходу 3 NATR', () => {
    const c = series([100, 103.5, 104.5, 102.4], 0.1);
    const r = B.manage(c, P({ takes: [110, 111, 112, 113, 114, 115], target: 115 }), O);
    assert.equal(r.reason, 'trail');
    assert.ok(Math.abs(r.ret - (104.6 - 1.5 - 100)) < 1e-9);
});

test('manage: комісії зменшують результат', () => {
    const c = series([100, 99, 97.4]);
    const r = B.manage(c, P(), { ...B.DEFAULTS });
    assert.ok(r.ret < -2.05);
});

test('portfolio: не більше двох угод одночасно і пауза після трьох стопів', () => {
    const tr = [
        { sym: 'A', t: 0, tx: 10, ret: -1 }, { sym: 'B', t: 1, tx: 11, ret: -1 }, { sym: 'C', t: 2, tx: 5, ret: 1 },
        { sym: 'D', t: 12, tx: 13, ret: -1 },            // третій стоп → пауза 60 хв від 13
        { sym: 'E', t: 20, tx: 30, ret: 1 }, { sym: 'F', t: 80, tx: 90, ret: 1 },
    ];
    assert.deepEqual(B.portfolio(tr).map(x => x.sym), ['A', 'B', 'D', 'F']);
});

test('stats: частка прибуткових, profit factor і результат на фіксовану суму', () => {
    const s = B.stats([{ tx: 1, ret: 2 }, { tx: 2, ret: -1 }], 200, 1000);
    assert.equal(s.n, 2); assert.equal(s.winPct, 50); assert.equal(s.pf, 2);
    assert.ok(Math.abs(s.pnlUsd - 2) < 1e-9);
});

test('runSymbol: стеля стопа й межа NATR зверху', () => {
    const t = B.runSymbol(series(longCase()), { ...T, stopCap: 0.5 })[0];
    assert.ok(Math.abs(t.riskPct - 0.5) < 1e-9);
    assert.equal(B.runSymbol(series(longCase()), { ...T, maxNatr: 0.5 }).length, 0);
});

test('stats: cmpPct — 150 % балансу на угоду з реінвестуванням', () => {
    const s = B.stats([{ tx: 1, ret: 2 }, { tx: 2, ret: 2 }]);
    assert.ok(Math.abs(s.cmpPct - (1.03 * 1.03 - 1) * 100) < 1e-9);
});

test('manage: оптимістичний порядок (перевірка чутливості) — спершу тейки', () => {
    const c = series([100, 100], 3);
    assert.notEqual(B.manage(c, P(), { ...O, optimistic: true }).reason, 'stop');
});

// --- Налаштування конструктора, які додано до рушія (18.12): межа обсягу зверху, стоп від входу, таймер,
// трейлінг лише після тейка, блок монети після стопів підряд, ліміт входів у монету за добу ---
test('runSymbol: обсяг за добу обмежено й зверху', () => {
    assert.equal(B.runSymbol(series(longCase()), { ...T, maxVol24: 1e6 }).length, 0);
    assert.equal(B.runSymbol(series(longCase()), { ...T, maxVol24: 1e12 }).length, 1);
});

test('runSymbol: стоп «від входу» — на stopReserve % від ціни входу, без ретест-зони', () => {
    const [t] = B.runSymbol(series(longCase()), { ...T, stopMode: 'entry', stopReserve: 3 });
    assert.ok(Math.abs(t.stop - t.entry * 0.97) < 1e-9);
});

test('manage: таймер закриває угоду за закриттям через timerMin хв', () => {
    const c = series([100, 100.2, 100.1, 100.3, 100.2], 0.05);
    const r = B.manage(c, P({ takes: [110], target: 110 }), { ...O, timerMin: 2 });
    assert.equal(r.reason, 'timer');
    assert.equal(r.exitI, 2);
    assert.ok(Math.abs(r.ret - 0.1) < 1e-9);
});

test('manage: трейлінг «лише після часткового тейка» не вмикається без тейка', () => {
    const c = series([100, 103.5, 104.5, 102.4], 0.1);
    const plan = P({ takes: [110, 111, 112, 113, 114, 115], target: 115 });
    assert.equal(B.manage(c, plan, { ...O, trailAfterTp: true }).reason, 'end');
    const withTake = B.manage(c, P({ takes: [103, 111, 112, 113, 114, 115], target: 115 }), { ...O, trailAfterTp: true });
    assert.equal(withTake.reason, 'trail');
});

test('afterTrade: пауза після угоди, блок монети після N стопів підряд і ліміт входів за добу', () => {
    const o = { ...B.DEFAULTS, pauseMin: 60, coinBlockN: 2, coinBlockMin: 300, dayLimit: 2 };
    const st = { pauseUntil: -Infinity, lossRow: 0, entries: [] };
    B.afterTrade(st, { t: 0, tx: 10, ret: -1, reason: 'stop' }, o);
    assert.equal(st.pauseUntil, 70);
    assert.equal(B.dayFull(st, 80, o), false);
    B.afterTrade(st, { t: 80, tx: 90, ret: -1, reason: 'stop' }, o);
    assert.equal(st.pauseUntil, 390);                  // другий стоп підряд — блок на 300 хв
    assert.equal(B.dayFull(st, 400, o), true);         // уже 2 входи за добу
    assert.equal(B.dayFull(st, 1441, o), false);       // перший вхід випав з доби
    B.afterTrade(st, { t: 1500, tx: 1510, ret: 1, reason: 'takes' }, o);
    assert.equal(st.lossRow, 0);                       // прибуток обнуляє серію
    const off = { ...o, coinBlockN: 0, dayLimit: 0 };
    const s2 = { pauseUntil: -Infinity, lossRow: 0, entries: [] };
    for (let k = 0; k < 5; k++) B.afterTrade(s2, { t: k * 100, tx: k * 100 + 1, ret: -1, reason: 'stop' }, off);
    assert.equal(s2.pauseUntil, 461);
    assert.equal(B.dayFull(s2, 500, off), false);
});
