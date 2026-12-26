// Профіль «Свій»: власні числа стратегії поверх готового профілю (js/trade/strat-core.js, settings.strat[id].own)
const test = require('node:test');
const assert = require('node:assert/strict');
const S = require('../js/trade/strat-core.js');
const T = require('../js/trade/strat-catalog.js');

const walk = (n, seed = 3) => {
    let s = seed, p = 100;
    const c = { t: [], o: [], h: [], l: [], c: [], v: [] }, r = () => (s = (s * 16807) % 2147483647) / 2147483647;
    for (let i = 0; i < n; i++) { const o = p; p *= 1 + (r() - 0.5) * 0.006; c.t.push(i); c.o.push(o); c.c.push(p); c.h.push(Math.max(o, p) * (1 + r() * 0.001)); c.l.push(Math.min(o, p) * (1 - r() * 0.001)); c.v.push(1000 * (0.5 + r() * 3)); }
    return c;
};

test('кожне число кожного профілю або налаштовується, або належить до виходів; готові числа — у межах', () => {
    // службові поля профілю (таймфрейм, одиниця відстаней, ведення після тейка) — не числа для конструктора
    const EXITS = ['grid', 'gridPct', 'be', 'trail', 'trailFrom', 'side', 'tf', 'unit', 'trailTp', 'beOff'];
    for (const id of S.SAVE_IDS) for (const p of S.PROFS) for (const [k, v] of Object.entries(S.PROFILES[id][p])) {
        if (EXITS.includes(k)) continue;
        const q = S.paramOf(id, k);
        assert.ok(q, `${id}.${k}`); assert.ok(v >= q.min && v <= q.max, `${id}.${p}.${k} = ${v}`);
        assert.ok(T.PARAM_TXT[k] && T.PARAM_TXT[k].label, k);
    }
});

test('normOwn: лише відомі числа, у межах, цілі округлено; те саме, що в профілі, не зберігається', () => {
    assert.deepEqual(S.normOwn('lvlBounce', 'mid', { zone: '0.5', touch: 2.6, tp: 2, sl: 999, junk: 1, back: 'x' }), { touch: 3, zone: 0.5, sl: 5 });
    for (const v of [null, 5, 'x', [], {}, { tp: 2 }]) assert.equal(S.normOwn('lvlBounce', 'mid', v), null);
    assert.equal(S.normOwn('denBounce', 'mid', { sl: 40 }).sl, S.STOP_CAP, 'стоп не далі стелі');
    assert.equal(S.normOwn('impCont', 'calm', { slPct: 40 }).slPct, S.STOP_CAP);
    assert.equal(S.normOwn('nope', 'mid', { sl: 1 }), null);
});

test('profile: налаштування стратегії з own — профіль із заміненими числами; рядок — як раніше', () => {
    const x = { p: 'calm', own: { tp: 3 } };
    assert.deepEqual(S.profile('lvlBreak', x), { ...S.PROFILES.lvlBreak.calm, tp: 3 });
    assert.deepEqual(S.profile('lvlBreak', { p: 'agro' }), S.PROFILES.lvlBreak.agro);
    assert.equal(S.profile('lvlBreak', 'mid'), S.PROFILES.lvlBreak.mid);
    assert.equal(S.PROFILES.lvlBreak.calm.tp, 2, 'готовий профіль не змінився');
    assert.equal(S.profile('lvlBreak', { p: 'calm', own: { brk: 1e9 } }).brk, S.paramOf('lvlBreak', 'brk').max);
});

test('база: own зберігається й доходить до сервера; без нього ключа немає', () => {
    const raw = { lvlBreak: { p: 'mid', live: true, own: { tp: 4, junk: 1 } }, trBreak: { p: 'mid', live: true, own: { tp: 3 } }, dca: { live: true, own: { tp: 2 } } };
    const n = S.normLive(raw);
    assert.deepEqual(n.lvlBreak, { p: 'mid', live: true, own: { tp: 4 } });
    assert.deepEqual(n.trBreak, { p: 'mid', live: true });
    assert.deepEqual(n.dca.own, { tp: 2 });
    assert.deepEqual(S.liveList(raw).find(x => x.id === 'lvlBreak').own, { tp: 4 });
});

test('історія й сервер беруть свої числа однаково', () => {
    const c = walk(3000), x = { p: 'agro', own: { sl: 0.3, zone: 0.8, pause: 5 } };
    const own = S.run('lvlBounce', c, x), base = S.run('lvlBounce', c, 'agro');
    assert.ok(own.length > 0); assert.notDeepEqual(own, base);
    for (const t of own) assert.ok(t.stop !== undefined && t.target !== undefined);
    const { out } = S.scan('lvlBounce', c, x), k = out.findLastIndex(Boolean);
    const cut = Object.fromEntries(Object.entries(c).map(([q, v]) => [q, v.slice(0, k + 1)]));
    assert.deepEqual(S.liveSignal('lvlBounce', cut, x).sig, out[k]);
    // найдовші дозволені рівні вміщаються у вікно сервера (2000 свічок)
    for (const id of S.LIVE_IDS) { const a = S.paramOf(id, 'maxAge'), p = S.paramOf(id, 'pivot') || S.paramOf(id, 'pr'); if (a && p) assert.ok(a.max + 2 * p.max < 1900, id); }
});

test('усереднення: будь-які дозволені числа не виводять угоду за ризик і стелю', () => {
    for (const own of [{ so: 10, volX: 2.5, sl: 50 }, { so: 1, step: 10, sl: 2 }, { so: 10, step: 0.2, stepX: 1, volX: 1 }]) {
        const z = S.dcaSize(S.profile('dca', { p: 'mid', own }), 1000, 1, S.DCA_MAX_USD);
        assert.ok(z.budget > 0 && z.budget <= S.DCA_MAX_USD && z.budget * z.lossFrac <= 10 + 1e-9, JSON.stringify(own));
    }
});
