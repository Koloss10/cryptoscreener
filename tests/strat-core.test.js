// Тести каталогу стратегій бота (js/trade/strat-core.js): node --test tests/
const test = require('node:test');
const assert = require('node:assert/strict');
const S = require('../js/trade/strat-core.js');

// Свічки з масиву [o, h, l, c, v]; t — хвилини від 0
function cols(rows) {
    const n = rows.length, c = { t: new Float64Array(n), o: new Float64Array(n), h: new Float64Array(n), l: new Float64Array(n), c: new Float64Array(n), v: new Float64Array(n) };
    rows.forEach((r, i) => { c.t[i] = i; c.o[i] = r[0]; c.h[i] = r[1]; c.l[i] = r[2]; c.c[i] = r[3]; c.v[i] = r[4] ?? 1000; });
    return c;
}
// Ціна «пилкою» біля p з амплітудою a (щоб NATR був стабільним)
const saw = (n, p, a, v = 1000) => Array.from({ length: n }, (_, i) => { const x = p + (i % 2 ? a : -a) * 0.3; return [x, x + a, x - a, x, v]; });
const line = (n, from, to, a, v = 1000) => Array.from({ length: n }, (_, i) => { const x = from + (to - from) * i / Math.max(1, n - 1); return [x, x + a, x - a, x, v]; });
function slice(c, m) { const o = {}; for (const k of Object.keys(c)) o[k] = c[k].slice(0, m); return o; }

// Детермінований «випадковий» ринок зі сплесками: щоб перевіряти, що сигнал не зазирає вперед
function walk(n, seed = 7, drift = 0) {
    let s = seed, p = 100;
    const rnd = () => ((s = (s * 16807) % 2147483647) / 2147483647);
    return cols(Array.from({ length: n }, (_, i) => {
        const jump = rnd() < 0.004 ? (rnd() - 0.5) * 6 : 0;
        const o = p; p = Math.max(1, p * (1 + drift + (rnd() - 0.5) * 0.004 + jump / 100));
        const h = Math.max(o, p) * (1 + rnd() * 0.002), l = Math.min(o, p) * (1 - rnd() * 0.002);
        return [o, h, l, p, 1000 * (1 + rnd() * 2 + (jump ? 8 : 0))];
    }));
}

test('каталог: 9 стратегій, у кожній три профілі; плотності — лише опис', () => {
    assert.equal(S.LIST.length, 9);
    assert.equal(new Set(S.LIST.map(x => x.id)).size, 9);
    for (const x of S.LIST) {
        assert.deepEqual(Object.keys(S.PROFILES[x.id]), ['calm', 'mid', 'agro'], x.id);
        assert.equal(S.canRun(x.id), x.needs === 'candles', x.id);
    }
    assert.deepEqual(S.LIST.filter(x => x.needs === 'book').map(x => x.id).sort(), ['denBounce', 'denBreak']);
    assert.deepEqual(S.run('denBounce', cols(saw(50, 100, 0.2)), 'mid'), []);
});

test('профіль: невідомий → «Помірний», невідома стратегія → null', () => {
    assert.deepEqual(S.profile('lvlBreak', 'xxx'), S.PROFILES.lvlBreak.mid);
    assert.equal(S.profile('nope', 'mid'), null);
    assert.equal(S.normProfile('agro'), 'agro');
    assert.equal(S.normProfile(5), 'mid');
});

test('пробій рівня: закриття над опором → Long за відкриттям наступної свічки, стоп і тейк у NATR від входу', () => {
    // пік 102 (рівень), потім боковик під ним, потім закриття 102,6
    const rows = [...saw(200, 100, 0.2), [100, 102, 99.8, 100.2], ...saw(200, 100.5, 0.2), [100.6, 102.7, 100.5, 102.6, 5000], ...saw(60, 102.8, 0.2)];
    const tr = S.run('lvlBreak', cols(rows), 'agro');
    assert.ok(tr.length >= 1, 'є угода');
    const t = tr[0];
    assert.equal(t.dir, 1);
    assert.equal(t.t, 402);
    assert.ok(Math.abs(t.entry - rows[402][0]) < 1e-9, 'вхід за відкриттям');
    const u = t.natr / 100 * t.entry, pr = S.profile('lvlBreak', 'agro');
    assert.ok(Math.abs(t.stop - (t.entry - pr.sl * u)) < 1e-9, 'стоп від входу');
    assert.ok(Math.abs(t.target - (t.entry + pr.tp * u)) < 1e-9, 'тейк від входу');
});

test('пробій рівня: свічка проти пробою — входу немає', () => {
    const rows = [...saw(200, 100, 0.2), [100, 102, 99.8, 100.2], ...saw(200, 100.5, 0.2), [102.9, 102.95, 100.5, 102.6, 5000], ...saw(60, 102.8, 0.2)];
    assert.ok(!S.run('lvlBreak', cols(rows), 'agro').some(t => t.t === 402));
});

test('відскок від рівня: дотик до опору й закриття нижче → Short', () => {
    const rows = [...saw(200, 100, 0.2), [100, 102, 99.8, 100.2], ...saw(200, 100.5, 0.2), [101.5, 101.95, 100.5, 100.9], ...saw(60, 100.5, 0.2)];
    const tr = S.run('lvlBounce', cols(rows), 'agro');
    assert.ok(tr.length >= 1);
    assert.equal(tr[0].dir, -1);
    assert.equal(tr[0].t, 402);
    assert.ok(tr[0].stop > 102, 'стоп над рівнем');
    // прокол рівня глибше допуску — відскоку немає
    const deep = rows.slice(); deep[401] = [101.5, 102.6, 100.5, 100.9];
    assert.ok(!S.run('lvlBounce', cols(deep), 'agro').some(t => t.t === 402));
});

test('пробій похилої: знижувальні вершини, потім закриття над лінією → Long', () => {
    // вершини 104 (свічка 30) і 103 (свічка 90) → лінія спадає на 1/60 за свічку
    const rows = saw(200, 100, 0.2);
    rows[30] = [100, 104, 99.8, 100]; rows[90] = [100, 103, 99.8, 100];
    rows[150] = [100.1, 102.4, 100, 102.3, 5000];       // лінія тут ≈ 102,0
    saw(49, 102.6, 0.2).forEach((r, q) => { rows[151 + q] = r; });
    const tr = S.run('trBreak', cols(rows), 'agro');
    assert.ok(tr.length >= 1);
    assert.equal(tr[0].dir, 1);
    assert.equal(tr[0].t, 151);
});

test('затухання імпульсу: монета за добу +60 %, за 2 год ще +10 %, сплеск обсягу → Short проти руху', () => {
    const rows = [...saw(300, 100, 0.3), ...line(1200, 100, 160, 0.3), ...line(60, 160, 175, 0.3), [175, 176.5, 174.8, 176.3, 20000], ...saw(120, 176, 0.3)];
    const tr = S.run('impFade', cols(rows), 'mid');
    assert.ok(tr.length >= 1);
    assert.equal(tr[0].dir, -1);
    assert.equal(tr[0].t, 1561);
    const pr = S.profile('impFade', 'mid');
    assert.ok(Math.abs(tr[0].stop / tr[0].entry - 1 - pr.slPct / 100) < 1e-9, 'стоп 15 % від входу');
    // без сплеску обсягу — входу немає
    const quiet = rows.slice(); quiet[1560] = [175, 176.5, 174.8, 176.3, 1000];
    assert.equal(S.run('impFade', cols(quiet), 'mid').filter(t => t.t === 1561).length, 0);
});

test('продовження імпульсу: +80 % від мінімуму доби і ще росте → Long, два тейки по чверті позиції', () => {
    const rows = [...saw(1500, 100, 0.3), ...line(300, 100, 185, 0.3), ...line(60, 185, 195, 0.3), ...saw(100, 195, 0.3)];
    const tr = S.run('impCont', cols(rows), 'mid');
    assert.ok(tr.length >= 1);
    assert.equal(tr[0].dir, 1);
    assert.ok(tr[0].t >= 1770 && tr[0].t <= 1800, `вхід @${tr[0].t}`);
    const pr = S.profile('impCont', 'mid'), p = S.plan(0, { dir: 1, stopPct: pr.slPct, tpPct: pr.tpPct }, 100, 1, pr);
    assert.deepEqual(p.takes.map(x => +x.toFixed(6)), [105, 110]);
    assert.deepEqual(S.mgOpt(pr).gridPct, 50);
    // лише лонг: падіння на 80 % від максимуму доби не дає шорту
    const down = [...saw(1500, 200, 0.3), ...line(300, 200, 40, 0.3), ...line(60, 40, 38, 0.3), ...saw(100, 38, 0.3)];
    assert.equal(S.run('impCont', cols(down), 'mid').length, 0);
});

test('DCA: падіння добирає страхувальні ордери, повернення закриває угоду в плюс', () => {
    const rows = [...line(60, 100, 95, 0.1), ...line(60, 95, 100, 0.1), ...saw(20, 100, 0.1)];
    const tr = S.run('dca', cols(rows), 'mid');
    assert.ok(tr.length >= 1);
    const t = tr[0];
    assert.equal(t.reason, 'tp');
    assert.ok(t.fills >= 2, 'добрано ордери');
    assert.ok(t.ret > 0);
    assert.ok(t.entry < 100 && t.entry > 95, 'середня ціна між входом і дном');
});

test('DCA: без стопу (як у конструкторі) угода при падінні тримається до кінця історії', () => {
    const rows = line(200, 100, 70, 0.1);
    assert.equal(S.profile('dca', 'calm').sl, 0);
    const t = S.run('dca', cols(rows), 'calm')[0];
    assert.equal(t.reason, 'end');
    assert.equal(t.stop, null);
    assert.equal(t.fills, 5, 'добрано всі страхувальні');
    assert.ok(t.ret < 0);
});

test('жодна стратегія не зазирає вперед: угоди на обрізаній історії збігаються з повною', () => {
    for (const x of S.LIST.filter(x => S.canRun(x.id))) {
        const c = x.id.startsWith('imp') ? walk(6000, 7, 0.0005) : walk(6000);
        for (const p of ['calm', 'mid', 'agro']) {
            const full = S.run(x.id, c, p);
            const m = 4000, part = S.run(x.id, slice(c, m), p).filter(t => t.tx < m - 1);
            const want = full.filter(t => t.tx < m - 1);
            assert.deepEqual(part, want, `${x.id}/${p}`);
        }
        assert.ok(['calm', 'mid', 'agro'].some(p => S.run(x.id, c, p).length > 0), `${x.id}: на ринку зі сплесками є угоди`);
    }
});

test('наживо: кожен сигнал повної історії той самий на історії, обрізаній до його свічки', () => {
    for (const x of S.LIST.filter(x => S.canRun(x.id) && x.id !== 'dca')) {
        const c = x.id.startsWith('imp') ? walk(3000, 7, 0.0005) : walk(3000);
        for (const p of ['calm', 'mid', 'agro']) {
            const { out } = S.scan(x.id, c, p);
            const at = out.map((s, k) => (s ? k : -1)).filter(k => k >= 0);
            const quiet = out.map((s, k) => (!s && k % 7 === 0 && k > 100 ? k : -1)).filter(k => k >= 0);
            for (const k of quiet.slice(0, 300)) assert.equal(S.liveSignal(x.id, slice(c, k + 1), p), null, `${x.id}/${p}: без сигналу @${k}`);
            for (const k of at.slice(0, 40)) {
                const L = S.liveSignal(x.id, slice(c, k + 1), p);
                assert.ok(L, `${x.id}/${p}: сигнал на свічці ${k}`);
                assert.deepEqual(L.sig, out[k], `${x.id}/${p} @${k}`);
            }
        }
        assert.ok(['calm', 'mid', 'agro'].some(p => S.scan(x.id, c, p).out.some(Boolean)), `${x.id}: є сигнали`);
    }
    assert.equal(S.liveSignal('dca', walk(100), 'mid'), null);
    assert.equal(S.liveSignal('denBreak', walk(100), 'mid'), null);
});

test('підсумки перевірки: кількість, частка прибуткових, сума %', () => {
    const r = S.summary([{ ret: 2, tx: 1 }, { ret: -1, tx: 2 }, { ret: 1, tx: 3 }]);
    assert.equal(r.n, 3);
    assert.ok(Math.abs(r.winPct - 66.67) < 0.01);
    assert.equal(r.sumPct, 2);
    assert.equal(r.pf, 3);
});

test('свічки Bybit: сортування, без дублів і без свічки, що формується', () => {
    const m = 60e3, list = [[3 * m, '3', '4', '2', '3.5', '9', '30'], [m, '1', '2', '0.5', '1.5', '9', '10'], [m, '1', '2', '0.5', '1.5', '9', '10'], [4 * m, '4', '5', '3', '4', '9', '40']];
    const c = S.columns(list, 4.5 * m);
    assert.deepEqual([...c.t], [1, 3]);
    assert.deepEqual([...c.v], [10, 30]);
    assert.equal(c.c[1], 3.5);
});

test('тексти каталогу: усі стратегії описано, профілі простими словами, без чужих назв', () => {
    const T = require('../js/trade/strat-catalog.js');
    for (const x of S.LIST) {
        const t = T.TEXT[x.id];
        assert.ok(t && x.name && t.short && t.how.length >= 2, x.id);
        assert.ok(T.FAMILIES[x.family], x.id);
        for (const p of S.PROFS) assert.ok(T.facts(x.id, S.profile(x.id, p)).length >= 2, `${x.id}/${p}`);
    }
    const all = JSON.stringify(T) + require('fs').readFileSync(require.resolve('../js/trade/strat-core.js'), 'utf8');
    assert.ok(!/diops/i.test(all));
    assert.deepEqual(T.facts('dca', S.profile('dca', 'mid')).slice(0, 1), ['8 страхувальних, перший крок 1 %']);
});

test('торгівля каталогом: лише відомі стратегії зі свічками, live строго true, профіль за замовчуванням «Помірний»', () => {
    const raw = { lvlBreak: { p: 'agro', live: true }, impFade: { live: 'true' }, dca: { live: true }, denBreak: { live: true }, nope: { live: true }, trBreak: { p: 'x', live: true } };
    assert.deepEqual(S.normLive(raw), { lvlBreak: { p: 'agro', live: true }, trBreak: { p: 'mid', live: true }, impFade: { p: 'mid', live: false }, denBreak: { p: 'mid', live: true }, dca: { p: 'mid', live: true } });
    assert.deepEqual(S.liveList(raw).map(x => x.id).sort(), ['dca', 'denBreak', 'lvlBreak', 'trBreak']);
    assert.deepEqual([...S.SAVE_IDS].sort(), [...S.LIVE_IDS, ...S.BOOK_IDS, 'dca'].sort());
    assert.deepEqual([...S.BOOK_IDS].sort(), S.LIST.filter(x => x.needs === 'book').map(x => x.id).sort());
    for (const id of S.BOOK_IDS) { assert.equal(S.canRun(id), false, 'на історії не перевірити'); for (const p of S.PROFS) for (const k of ['wallX', 'sl', 'rr', 'tmr', 'pause']) assert.ok(S.profile(id, p)[k] > 0, id + p + k); }
    for (const v of [null, [], 'x', 5]) assert.deepEqual(S.normLive(v), {});
    assert.deepEqual([...S.LIVE_IDS].sort(), S.LIST.filter(x => x.needs === 'candles' && x.id !== 'dca').map(x => x.id).sort());
});

test('монети стратегії: свої для кожної, лише пари USDT, без дублів, до STRAT_SYMS_MAX; порожньо — пари бота', () => {
    const many = Array.from({ length: 40 }, (_, i) => `C${i}USDT`);
    const n = S.normLive({ lvlBreak: { p: 'agro', live: true, syms: ['btcusdt', 'ETHUSDT', 'ETHUSDT', 'bad', 'X', 5, 'SOL-USDT'] },
        dca: { live: true, syms: many }, trBreak: { live: true, syms: 'BTCUSDT' }, impFade: { live: true, syms: [] } });
    assert.deepEqual(n.lvlBreak, { p: 'agro', live: true, syms: ['BTCUSDT', 'ETHUSDT'] });
    assert.equal(n.dca.syms.length, S.STRAT_SYMS_MAX);
    assert.deepEqual(n.trBreak, { p: 'mid', live: true });
    assert.deepEqual(n.impFade, { p: 'mid', live: true });
    assert.deepEqual(S.liveList({ lvlBreak: { live: true, syms: ['BTCUSDT'] }, trBreak: { live: true } }),
        [{ id: 'lvlBreak', p: 'mid', syms: ['BTCUSDT'], spec: 'mid' }, { id: 'trBreak', p: 'mid', syms: null, spec: 'mid' }]);
    assert.deepEqual(S.symsFor({ syms: ['BTCUSDT'] }, ['ETHUSDT']), ['BTCUSDT']);
    assert.deepEqual(S.symsFor({ syms: null }, ['ETHUSDT']), ['ETHUSDT']);
    assert.ok(JSON.stringify(S.normLive(Object.fromEntries(S.SAVE_IDS.map(id => [id, { p: 'agro', live: true, syms: many }])))).length < 6000, 'вміщається в межу bot_save (8000)');
});

test('вікно сервера (2000 свічок) дає ті самі сигнали, що й повна історія', () => {
    const cut = (c, a, b) => { const o = {}; for (const k of Object.keys(c)) o[k] = c[k].slice(a, b); return o; };
    let n = 0;
    for (const id of S.LIVE_IDS) {
        const c = id.startsWith('imp') ? walk(4000, 7, 0.0005) : walk(4000);
        for (const p of S.PROFS) {
            const { out } = S.scan(id, c, p);
            for (let k = 2100; k < 4000; k++) {
                if (!out[k] && k % 9) continue;
                const L = S.liveSignal(id, cut(c, k - 1999, k + 1), p);
                // NATR рахується з іншого початку — числа можуть відрізнятися в останніх знаках
                const near = (a, b) => (a && b ? Object.keys(b).every(q => typeof b[q] === 'number' ? Math.abs(a[q] - b[q]) <= 1e-9 * Math.abs(b[q]) : a[q] === b[q]) : a === b);
                assert.ok(near(L && L.sig, out[k]), `${id}/${p} @${k}: ${JSON.stringify(L && L.sig)} ≠ ${JSON.stringify(out[k])}`);
                if (out[k]) n++;
            }
        }
    }
    assert.ok(n > 50, `перевірено сигналів: ${n}`);
});

test('ведення угоди: частковий тейк 50 %, беззбиток, трейлінг 1,5 NATR від ходу 1 NATR, вихід на хибному пробої', () => {
    const o = S.mgOpt(S.profile('lvlBreak', 'mid'));
    assert.equal(o.grid, 1); assert.equal(o.gridPct, 50); assert.equal(o.beAfter, 1); assert.equal(o.beOff, 0);
    assert.equal(o.trailNatr, 1.5); assert.equal(o.trailFrom, 1); assert.equal(o.fakeNatr, 0.2); assert.equal(o.fakeMin, Infinity);
    const a = S.mgOpt(S.profile('lvlBounce', 'agro'));
    assert.equal(a.gridPct, 100); assert.equal(a.beAfter, 0); assert.equal(a.fakeNatr, Infinity);
    // «Затухання»: стоп далі за загальну стелю 5 % — стеля профілю
    const pr = S.profile('impFade', 'mid'), p = S.plan(0, { dir: -1, stopPct: pr.slPct, tpPct: pr.tpPct }, 100, 1, pr);
    assert.ok(Math.abs(p.stop - 115) < 1e-9 && Math.abs(p.target - 96) < 1e-9);
    assert.equal(p.u, 1, 'одиниця ведення — 1 % ціни');
});

test('DCA: перший страхувальний ордер — як перший, далі кожен у 1,5 раза більший', () => {
    const lad = S.dcaLadder(S.profile('dca', 'mid'));
    assert.equal(lad.length, 8);
    assert.deepEqual(lad.slice(0, 3).map(x => +x.v.toFixed(6)), [1, 1.5, 2.25]);
    assert.deepEqual(lad.slice(0, 3).map(x => +x.dev.toFixed(6)), [1, 2.4, 4.36]);
});

// ---------- «Своє»: готова стратегія як основа, свої налаштування поверх шаблону ----------
const full = id => Object.fromEntries(S.EDIT[id].map(([k, mn, mx]) => [k, mx]));

test('своє: у кожної стратегії є поля для зміни; числа шаблонів у межах полів і на їхньому кроці', () => {
    assert.deepEqual(Object.keys(S.EDIT).sort(), S.LIST.map(x => x.id).sort());
    for (const id of Object.keys(S.EDIT)) for (const p of S.PROFS) {
        const pr = S.profile(id, p);
        for (const [k, mn, mx, st] of S.EDIT[id]) {
            assert.ok(typeof pr[k] === 'number', `${id}.${k} є в профілі`);
            assert.ok(pr[k] >= mn && pr[k] <= mx, `${id}.${p}.${k} = ${pr[k]} у межах ${mn}…${mx}`);
            assert.ok(Math.abs(pr[k] / st - Math.round(pr[k] / st)) < 1e-6, `${id}.${p}.${k} = ${pr[k]} на кроці ${st}`);
        }
        // шаблон як «своє» без змін — це той самий шаблон
        assert.equal(S.normOwn(id, { ...pr }, p), null, id + p);
    }
});

test('своє: лише відомі поля, межі, крок, кома як десятковий знак; збіг із шаблоном відкидається', () => {
    assert.deepEqual(S.normOwn('lvlBreak', { sl: 0.7, tp: '2,55', touch: 99, fake: -3, tf: 1, minNatr: 9, bogus: 1, pause: 'x' }, 'mid'),
        { sl: 0.7, tp: 2.6, touch: 5, fake: 0 });
    assert.deepEqual(S.normOwn('lvlBreak', { sl: 1, tp: 3 }, 'mid'), null, 'усе як у «Помірному»');
    assert.deepEqual(S.normOwn('dca', { sl: 7.3, so: 2.4 }, 'calm'), { so: 2, sl: 7.5 });
    for (const v of [null, 5, 'x', [], undefined]) assert.equal(S.normOwn('lvlBreak', v, 'mid'), null);
    assert.equal(S.normOwn('nope', { sl: 1 }, 'mid'), null);
});

test('своє: профіль = шаблон зі змінами; ведення угоди й сигнали беруть свої числа', () => {
    const own = { p: 'mid', own: { sl: 0.6, tp: 2.5, part: 0, trail: 0 } }, pr = S.profile('lvlBounce', own);
    assert.equal(pr.sl, 0.6); assert.equal(pr.tp, 2.5); assert.equal(pr.part, 0); assert.equal(pr.touch, S.profile('lvlBounce', 'mid').touch);
    assert.ok(Object.isFrozen(pr));
    const o = S.mgOpt(pr);
    assert.equal(o.gridPct, 100); assert.equal(o.trailNatr, Infinity, 'трейлінг 0 — вимкнено');
    // свій стоп у % для імпульсу піднімає стелю стопа
    assert.equal(S.profile('impCont', { p: 'mid', own: { slPct: 12 } }).cap, 12);
    const pl = S.plan(0, { dir: 1, stopPct: 12, tpPct: 10 }, 100, 1, S.profile('impCont', { p: 'mid', own: { slPct: 12 } }));
    assert.equal(+pl.stop.toFixed(6), 88);
    // перевірка на історії зі своїм профілем відрізняється від шаблону, якщо змінено числа
    const c = walk(4000);
    const a = S.summary(S.run('lvlBreak', c, 'mid'), 100, 1000), b = S.summary(S.run('lvlBreak', c, { p: 'mid', own: { touch: 1, brk: 0.05, tp: 0.5, sl: 0.2 } }), 100, 1000);
    assert.notDeepEqual(a, b);
});

test('своє в налаштуваннях: p = own з base і змінами; без змін — шаблон; свої зміни зберігаються й при вибраному шаблоні', () => {
    const n = S.normLive({
        lvlBreak: { p: 'own', base: 'agro', own: { sl: 0.9 }, live: true },
        trBreak: { p: 'own', base: 'mid', own: { sl: 1 }, live: true },          // як у шаблоні — це просто шаблон
        impFade: { p: 'calm', base: 'mid', own: { tpPct: 5 } },                    // своє збережене, але вибрано шаблон
        dca: { p: 'own', own: { tp: 3 } },                                         // base не вказано — від «Помірного»
        impCont: { p: 'own', base: 'bad', own: 'x' },
    });
    assert.deepEqual(n.lvlBreak, { p: 'own', live: true, base: 'agro', own: { sl: 0.9 } });
    assert.deepEqual(n.trBreak, { p: 'mid', live: true });
    assert.deepEqual(n.impFade, { p: 'calm', live: false, base: 'mid', own: { tpPct: 5 } });
    assert.deepEqual(n.dca, { p: 'own', live: false, base: 'mid', own: { tp: 3 } });
    assert.deepEqual(n.impCont, { p: 'mid', live: false });
    assert.deepEqual(S.specOf('lvlBreak', n.lvlBreak), { p: 'agro', own: { sl: 0.9 } });
    assert.equal(S.specOf('impFade', n.impFade), 'calm');
    assert.deepEqual(S.liveList({ lvlBreak: n.lvlBreak }), [{ id: 'lvlBreak', p: 'own', syms: null, spec: { p: 'agro', own: { sl: 0.9 } } }]);
    // і для живого сигналу: liveSignal зі своїм профілем не падає
    assert.doesNotThrow(() => S.liveSignal('lvlBreak', walk(2000), S.specOf('lvlBreak', n.lvlBreak)));
    // найбільші свої зміни для всіх стратегій з монетами — у межі bot_save (8000 разом із «Зламом структури»)
    const many = Array.from({ length: 40 }, (_, i) => `C${i}USDT`);
    const big = Object.fromEntries(S.SAVE_IDS.map(id => [id, { p: 'own', base: 'agro', own: full(id), live: true, syms: many }]));
    assert.ok(JSON.stringify(S.normLive(big)).length < 4500, String(JSON.stringify(S.normLive(big)).length));
});

test('свої виходи: нормалізація — лише on === true, одиниці %, NATR, тіки, у стопах; межі; невідоме — за замовчуванням', () => {
    assert.equal(S.normExits(null), null);
    assert.equal(S.normExits({ on: 'true' }), null);
    assert.deepEqual(S.normExits({ on: true }), S.EXITS_DEFAULT);
    const x = S.normExits({ on: true, sl: { v: 99, u: 'pct' }, tp: { v: 3, u: 'rr' }, grid: 30, gridPct: 5, be: 9, beOff: 0.1,
        tr: { v: 12, u: 'tick' }, trFrom: { v: 1, u: 'natr' }, tmr: 90, junk: 1 });
    assert.deepEqual(x.sl, { v: S.STOP_CAP, u: 'pct' }, 'стоп у % — не далі стелі');
    assert.deepEqual(x.tp, { v: 3, u: 'rr' });
    assert.equal(x.grid, 10); assert.equal(x.gridPct, 10); assert.equal(x.be, 9); assert.equal(x.tmr, 90);
    assert.deepEqual(x.tr, { v: 12, u: 'tick' });
    assert.equal(x.junk, undefined);
    assert.equal(S.normExits({ on: true, sl: { v: 1, u: 'rr' } }).sl, null, 'стоп у стопах не має сенсу');
    assert.equal(S.normExits({ on: true, be: 5, grid: 2 }).be, 2, 'беззбиток не пізніше останнього тейка');
    const n = S.normLive({ lvlBreak: { live: true, exits: { on: true, tp: { v: 1, u: 'pct' } } }, trBreak: { live: true, exits: { on: false } }, dca: { live: true, exits: { on: true } } });
    assert.deepEqual(n.lvlBreak.exits.tp, { v: 1, u: 'pct' });
    assert.equal(n.trBreak.exits, undefined);
    assert.equal(n.dca.exits, undefined, 'у DCA свої тейк і стоп');
    assert.deepEqual(S.liveList({ lvlBreak: { live: true, exits: { on: true } } })[0].exits, S.EXITS_DEFAULT);
});

test('свої виходи: план — стоп і тейк у %, NATR, тіках і стопах; сітка тейків своя', () => {
    const pr = S.profile('lvlBreak', 'mid'), sg = { dir: 1, stop: 99, rr: 2, level: 99.5 }, natr = 0.5;   // u = 0,5 $ при вході 100
    const base = S.plan(0, sg, 100, natr, pr);
    assert.equal(base.stop, 99); assert.ok(Math.abs(base.target - 102) < 1e-9);
    const pct = S.plan(0, sg, 100, natr, pr, S.normExits({ on: true, sl: { v: 2, u: 'pct' }, tp: { v: 3, u: 'pct' }, grid: 3 }));
    assert.ok(Math.abs(pct.stop - 98) < 1e-9); assert.ok(Math.abs(pct.target - 103) < 1e-9);
    assert.deepEqual(pct.takes.map(x => +x.toFixed(6)), [101, 102, 103]);
    const nt = S.plan(0, sg, 100, natr, pr, S.normExits({ on: true, sl: { v: 2, u: 'natr' }, tp: { v: 1.5, u: 'rr' } }));
    assert.ok(Math.abs(nt.stop - 99) < 1e-9); assert.ok(Math.abs(nt.target - 101.5) < 1e-9);
    const tk = S.plan(0, sg, 100, natr, pr, S.normExits({ on: true, sl: { v: 50, u: 'tick' }, tp: { v: 120, u: 'tick' } }), 0.01);
    assert.ok(Math.abs(tk.stop - 99.5) < 1e-9); assert.ok(Math.abs(tk.target - 101.2) < 1e-9);
    const sh = S.plan(0, { dir: -1, stop: 101, rr: 2 }, 100, natr, pr, S.normExits({ on: true, tp: { v: 1, u: 'pct' } }));
    assert.equal(sh.stop, 101, 'стоп не задано — за структурою стратегії'); assert.ok(Math.abs(sh.target - 99) < 1e-9);
    const cap = S.plan(0, sg, 100, natr, pr, S.normExits({ on: true, sl: { v: 15, u: 'pct' } }));
    assert.ok(Math.abs(cap.stop - 100 * (1 - S.STOP_CAP / 100)) < 1e-9, 'стеля стопа діє');
    assert.equal(S.plan(0, sg, 100, natr, pr, S.normExits({ on: true, tp: { v: 5, u: 'tick' } })), null, 'тіки без кроку ціни — угоди немає');
});

test('свої виходи: ведення угоди — частковий тейк, беззбиток і трейлінг у NATR рушія', () => {
    const pr = S.profile('lvlBreak', 'agro'), p = S.plan(0, { dir: 1, stop: 99, rr: 2 }, 100, 0.5, pr,
        S.normExits({ on: true, grid: 2, gridPct: 60, be: 1, beOff: 0.1, tr: { v: 1, u: 'pct' }, trFrom: { v: 4, u: 'tick' }, tmr: 0 }), 0.25);
    const o = S.mgOpt(pr, S.normExits({ on: true, grid: 2, gridPct: 60, be: 1, beOff: 0.1, tr: { v: 1, u: 'pct' }, trFrom: { v: 4, u: 'tick' }, tmr: 0 }), p, 0.25);
    assert.equal(o.grid, 2); assert.equal(o.gridPct, 60); assert.equal(o.beAfter, 1); assert.equal(o.beOff, 0.1);
    assert.ok(Math.abs(o.trailNatr - 2) < 1e-9, '1 % від 100 = 1 $ = 2 NATR');
    assert.ok(Math.abs(o.trailFrom - 2) < 1e-9, '4 тіки по 0,25 = 1 $ = 2 NATR');
    assert.equal(o.timerMin, Infinity);
    const off = S.mgOpt(pr, S.normExits({ on: true }), p);
    assert.equal(off.trailNatr, Infinity); assert.equal(off.beAfter, 0); assert.equal(off.grid, 1); assert.equal(off.gridPct, 100);
    assert.deepEqual(S.mgOpt(pr), S.mgOpt(pr, null, p), 'без своїх виходів — як профіль');
});

test('свої виходи: перевірка на історії бере їх (стоп у % від входу), без них — як раніше', () => {
    const rows = [...saw(200, 100, 0.2), [100, 102, 99.8, 100.2], ...saw(200, 100.5, 0.2), [100.6, 102.7, 100.5, 102.6, 5000], ...saw(60, 102.8, 0.2)];
    const c = cols(rows);
    assert.deepEqual(S.run('lvlBreak', c, 'agro', -Infinity, Infinity, null), S.run('lvlBreak', c, 'agro'));
    const t = S.run('lvlBreak', c, 'agro', -Infinity, Infinity, S.normExits({ on: true, sl: { v: 1, u: 'pct' }, tp: { v: 2, u: 'tick' } }))[0];
    assert.ok(Math.abs(t.stop - t.entry * 0.99) < 1e-9);
    const tick = S.tickOf(c);
    assert.ok(tick > 0 && tick <= 0.02, 'тік оцінено за свічками: ' + tick);
    assert.ok(Math.abs(t.target - (t.entry + 2 * tick)) < 1e-6);
    assert.equal(S.tickOf(cols([[1.25, 1.5, 1, 1.25], [1.3, 1.35, 1.2, 1.3]])), 0.05);
    assert.equal(S.tickOf(cols([[100, 101, 99, 100]])), 1);
});

test('свої виходи: опис простими словами для картки', () => {
    const T = require('../js/trade/strat-catalog.js');
    assert.equal(T.exitsTxt(null), '');
    assert.equal(T.exitsTxt(S.normExits({ on: true, sl: { v: 1, u: 'pct' }, tp: { v: 3, u: 'rr' }, grid: 2, gridPct: 60, be: 1, tr: { v: 1.5, u: 'natr' }, trFrom: { v: 20, u: 'tick' }, tmr: 120 })),
        'Свої виходи: стоп 1 %, тейк 3 стопа сіткою з 2 (60 % позиції), беззбиток після 1-го тейка, трейлінг 1,5 NATR після ходу 20 тіків, таймер 2 год');
    assert.equal(T.exitsTxt(S.normExits({ on: true })), 'Свої виходи: стоп за структурою стратегії, тейк 2 стопа');
});

test('свої виходи вміщаються в межу bot_save (8000) разом із монетами всіх стратегій і «Зламом структури»', () => {
    const BC = require('../js/trade/bos-config.js');
    const many = Array.from({ length: 40 }, (_, i) => `COIN${i}XUSDT`);
    const ex = { on: true, sl: { v: 1.25, u: 'natr' }, tp: { v: 12.5, u: 'tick' }, grid: 10, gridPct: 55, be: 3, beOff: 0.15, tr: { v: 2.75, u: 'pct' }, trFrom: { v: 1.5, u: 'natr' }, tmr: 1440 };
    const strat = S.normLive(Object.fromEntries(S.SAVE_IDS.map(id => [id, { p: 'agro', live: true, syms: many, exits: ex }])));
    const settings = { enabled: true, exchange: 'bybit', symbols: many.slice(0, 10), deposit: 1000, riskPct: 1, lev: 3, maxOpen: 10, dailyLossPct: 3,
        cooldownMin: 15, maxHoldH: 24, ddPausePct: 10, coinDayMax: 3, stopsN: 3, stopsWinMin: 60, stopsPauseMin: 60, coinStopsN: 2, coinBlockMin: 240,
        btcMovePct: 2, btcWinMin: 15, marginCap: 500, bos: BC.normalize(BC.BASE), strat };
    const n = JSON.stringify(settings).length;
    assert.ok(n < 8000, 'розмір налаштувань ' + n);
});

test('своє разом зі своїми виходами й монетами для всіх стратегій і «Зламом структури» — у межі bot_save (8000)', () => {
    const BC = require('../js/trade/bos-config.js');
    const many = Array.from({ length: 40 }, (_, i) => `COIN${i}XUSDT`);
    const ex = { on: true, sl: { v: 1.25, u: 'natr' }, tp: { v: 12.5, u: 'tick' }, grid: 10, gridPct: 55, be: 3, beOff: 0.15, tr: { v: 2.5, u: 'pct' }, trFrom: { v: 1.5, u: 'natr' }, tmr: 1440 };
    const strat = S.normLive(Object.fromEntries(S.SAVE_IDS.map(id => [id, { p: 'own', base: 'agro', own: full(id), live: true, syms: many, exits: ex }])));
    assert.ok(Object.values(strat).every(x => x.own), 'своє збережено');
    assert.ok(strat.lvlBreak.exits && !strat.dca.exits, 'свої виходи — для всіх, крім DCA');
    const settings = { enabled: true, exchange: 'bybit', symbols: many.slice(0, 10), deposit: 1000, riskPct: 1, lev: 3, maxOpen: 10,
        cooldownMin: 15, maxHoldH: 24, ddPausePct: 10, coinDayMax: 3, stopsN: 3, stopsWinMin: 60, stopsPauseMin: 60, coinStopsN: 2, coinBlockMin: 240,
        btcMovePct: 2, btcWinMin: 15, marginCap: 500, bos: BC.normalize(BC.BASE), strat };
    assert.ok(JSON.stringify(settings).length < 8000, String(JSON.stringify(settings).length));
});

test('своє і свої виходи разом: сигнал і числа входу — зі свого, стоп і тейк — зі своїх виходів', () => {
    const pr = S.profile('lvlBreak', { p: 'mid', own: { sl: 2, tp: 6 } });
    const ex = S.normExits({ on: true, sl: { v: 1, u: 'pct' }, tp: { v: 2, u: 'rr' } });
    const p = S.plan(0, { dir: 1, slE: pr.sl, tp: pr.tp }, 100, 1, pr, ex, 0.01);
    assert.ok(Math.abs(p.stop - 99) < 1e-9 && Math.abs(p.target - 102) < 1e-9);
    const q = S.plan(0, { dir: 1, slE: pr.sl, tp: pr.tp }, 100, 1, pr, null, 0.01);
    assert.ok(Math.abs(q.stop - 98) < 1e-9 && Math.abs(q.target - 106) < 1e-9, 'без своїх виходів — числа свого');
    // трейлінг × NATR у своїх виходах для стратегії з одиницею 1 % ціни — від NATR угоди, а не від 1 %
    const ip = S.profile('impCont', 'mid'), ie = S.normExits({ on: true, tp: { v: 5, u: 'pct' }, tr: { v: 2, u: 'natr' }, trFrom: { v: 1, u: 'natr' } });
    const pl = S.plan(0, { dir: 1, stopPct: ip.slPct, tpPct: ip.tpPct }, 100, 0.5, ip, ie, 0.01), o = S.mgOpt(ip, ie, pl, 0.01);
    assert.ok(Math.abs(o.trailNatr * pl.u - 2 * 0.5) < 1e-9, 'трейлінг 2 NATR = 1 в ціні');
});
