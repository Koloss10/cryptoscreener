// Тести конструктора «Злам структури» (js/trade/bos-config.js): node --test tests/
const { test } = require('node:test');
const assert = require('node:assert/strict');
const C = require('../js/trade/bos-config.js');
const B = require('../js/trade/bos-core.js');

test('схема: ті самі розділи, що й у конструкторі з відео, ключі полів не повторюються', () => {
    assert.deepEqual(C.SECTIONS.map(s => s.title), ['Де', 'Каскад', 'Вхід', 'Вихід', 'Гроші']);
    const keys = C.CONTROLS.map(x => x.k);
    assert.equal(new Set(keys).size, keys.length);
    for (const x of C.CONTROLS) assert.ok(x.k in C.BASE, `немає значення за замовчуванням для ${x.k}`);
});

test('набір «як на знімках»: остаточні налаштування бота автора', () => {
    const c = C.normalize(C.PRESETS.screens.cfg);
    assert.deepEqual(c.flt, [{ m: 'natr', from: 0.8, to: null }, { m: 'vol24', from: 5e6, to: null }]);
    assert.equal(c.side, 'short');
    assert.equal(c.gridN, 6); assert.equal(c.gridPct, 80);
    assert.equal(c.maxOpen, 2); assert.equal(c.cap, 5); assert.equal(c.serWin, 1440);
});

test('normalize: числа обрізано до меж, невідомі ключі й заборонені варіанти відкинуто', () => {
    const c = C.normalize({ usd: 1e9, gridN: -3, side: 'sideways', how: 'jump', hack: 1, zk: 'yes',
        bl: ['btc', 'ETHUSDT', 'bad coin!', 'btc'], flt: [{ m: 'natr', from: '2', to: 4 }, { m: 'rsi', from: 1 }] });
    assert.equal(c.usd, 5000);
    assert.equal(c.gridN, 1);
    assert.equal(c.side, 'short');                    // невідомий напрям → як у наборі
    assert.equal(c.how, 'break');                     // невідомий режим входу → як у наборі
    assert.equal(c.zk, true);
    assert.equal('hack' in c, false);
    assert.deepEqual(c.bl, ['BTCUSDT', 'ETHUSDT']);
    assert.deepEqual(c.flt, [{ m: 'natr', from: 2, to: 4 }]);
});

test('toEngine: набір «як казав автор» дає ті самі параметри, що й перевірка на історії', () => {
    const { opt, pf, stake } = C.toEngine(C.PRESETS.speech.cfg);
    assert.equal(opt.side, 'short');
    assert.equal(opt.entry, 'approach'); assert.equal(opt.entryNatr, 0.3);
    assert.equal(opt.minNatr, 2); assert.equal(opt.maxNatr, 4); assert.equal(opt.minVol24, 75e6); assert.equal(opt.maxVol24, Infinity);
    assert.equal(opt.zakol, 0.3); assert.equal(opt.firstMax, 2); assert.equal(opt.stepMax, 8); assert.equal(opt.maxLevels, 4);
    assert.equal(opt.pauseMin, 60); assert.equal(opt.againstCandles, 1); assert.equal(opt.nearPrev, 1);
    assert.equal(opt.grid, 6); assert.equal(opt.gridPct, 80); assert.equal(opt.stopMode, 'retest');
    assert.equal(opt.stopOff, 0.2); assert.equal(opt.stopReserve, 4); assert.equal(opt.stopCap, 5);
    assert.equal(opt.beAfter, 2); assert.equal(opt.trailNatr, 1.5); assert.equal(opt.trailFrom, 3);
    assert.equal(opt.fakeNatr, 1.5); assert.equal(opt.fakeMin, 10);
    assert.deepEqual(pf, { maxOpen: 2, lossN: 3, lossWin: 1440, lossPause: 60 });
    assert.equal(stake, 200);
    for (const k of Object.keys(opt)) assert.ok(k in B.DEFAULTS, `рушій не знає параметра ${k}`);
});

test('toEngine: вимкнені галочки вимикають відповідну частину рушія', () => {
    const { opt, pf } = C.toEngine({ ...C.BASE, zk: false, maxOn: false, cd: false, rev: false, be: false, tr: false, fk: false,
        tm: true, tmMin: 30, take: 'one', stop: 'entry', cap: 0, ser: false, app: false, brk: true, maxUsd: 300 });
    assert.equal(opt.zakol, 0); assert.equal(opt.maxLevels, 99);
    assert.equal(opt.againstCandles, 0); assert.equal(opt.nearPrev, 0);
    assert.equal(opt.beAfter, 0); assert.equal(opt.trailFrom, Infinity); assert.equal(opt.fakeMin, -1);
    assert.equal(opt.timerMin, 30); assert.equal(opt.grid, 1); assert.equal(opt.gridPct, 100);
    assert.equal(opt.stopMode, 'entry'); assert.equal(opt.stopCap, Infinity);
    assert.equal(opt.entry, 'break'); assert.equal(opt.entryNatr, 0.2);
    assert.equal(pf.lossN, Infinity);
    assert.equal(pf.maxOpen, 1);                      // 300 $ у ринку — лише одна угода по 200 $
});

test('summary: короткий підсумок кожного розділу', () => {
    const s = C.summary(C.PRESETS.speech.cfg);
    assert.match(s.where, /NATR 2–4 · обсяг від 75 млн \$ · без TradFi/);
    assert.match(s.cascade, /^шорт: каскад 2–4 рівнів/);
    assert.match(s.entry, /на підході до рівня на 0,3 NATR/);
    assert.match(s.exit, /сіткою з 6 \(закриваємо 80 %\)/);
    assert.match(s.money, /^200 \$ на угоду, не більше 2 одночасно/);
});

test('збережений конфіг вміщується в налаштування бота (bot_save приймає до 8000 символів)', () => {
    const big = C.normalize({ ...C.BASE, mode: 'one', coin: '1000PEPE', bl: Array.from({ length: 30 }, (_, i) => 'COINXYZABCD' + i),
        flt: Array(4).fill({ m: 'vol24', from: 123456789.5, to: 987654321.5 }), win: [{ a: 1, b: 2 }, { a: 3, b: 4 }, { a: 5, b: 6 }],
        shares: Array(20).fill(5), days: 'own' });
    const j = JSON.stringify(big), asJsonb = j.length + (j.match(/[:,]/g) || []).length;   // jsonb::text додає пробіли
    assert.ok(asJsonb < 4000, asJsonb);
    const fs = require('node:fs'), path = require('node:path');
    const dir = path.join(__dirname, '../supabase/migrations');
    const last = fs.readdirSync(dir).filter(f => fs.readFileSync(path.join(dir, f), 'utf8').includes('function public.bot_save')).sort().pop();
    assert.match(fs.readFileSync(path.join(dir, last), 'utf8'), /length\(p_settings::text\) > 8000/);
});

// Знімок параметрів рушія для набору «як на знімках»: нові поля конструктора за замовчуванням вимкнені й нічого тут не змінюють
test('toEngine(BASE): нові налаштування за замовчуванням не змінюють поведінку рушія', () => {
    const snap = '{"opt":{"side":"short","minNatr":0.8,"maxNatr":"Inf","minVol24":5000000,"maxVol24":"Inf","zakol":0.3,"firstMax":2,"stepMax":8,"merge":0.3,"minLevels":2,"maxLevels":4,"targetOff":0,"entry":"approach","entryNatr":0.3,"againstCandles":1,"nearPrev":1,"pauseMin":60,"coinBlockN":0,"coinBlockMin":60,"dayLimit":0,"grid":6,"gridPct":80,"stopMode":"retest","stopOff":0.2,"stopReserve":4,"stopCap":5,"timerMin":"Inf","beAfter":2,"beOff":0.05,"trailNatr":1.5,"trailFrom":3,"trailAfterTp":false,"fakeNatr":1.5,"fakeMin":10},"pf":{"maxOpen":2,"lossN":3,"lossWin":1440,"lossPause":60},"stake":200,"bl":[],"tradfi":false}';
    const { opt, pf, stake, bl, tradfi } = C.toEngine(C.BASE);
    const base = { ...B.DEFAULTS, ...opt };
    const want = JSON.parse(snap, (k, v) => (v === 'Inf' ? Infinity : v));
    for (const [k, v] of Object.entries(want.opt)) assert.equal(base[k], v, k);
    // ключі, яких знімок не має, мають значення рушія за замовчуванням (тобто вимкнено)
    for (const k of Object.keys(opt)) if (!(k in want.opt)) assert.deepEqual(opt[k], B.DEFAULTS[k], `${k} має бути вимкнено`);
    assert.deepEqual({ pf, stake, bl, tradfi }, { pf: want.pf, stake: want.stake, bl: want.bl, tradfi: want.tradfi });
});
