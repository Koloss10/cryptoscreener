// Каталог стратегій бота Scope: сигнали на хвилинних свічках, три профілі ризику на кожну стратегію і перевірка на історії.
// Сигнал рахується за ЗАКРИТОЮ свічкою, вхід — ринком за відкриттям наступної (так само й наживо: сигнал на останній
// закритій свічці, вхід зараз). Ведення угоди (стоп, тейки сіткою, беззбиток, трейлінг, таймер) — той самий код, що
// й у стратегії «Злам структури» (BosCore.openTrade / tradeStep / closeTrade), тож історія і сервер не розходяться.
// Рівні — BosCore.makeLevels (з п'ятихвилинних свічок), похилі — через вершини й западини п'ятихвилинних свічок,
// NATR — BosCore.natrSeries (ATR(14) п'ятихвилинних свічок у % ціни).
// Дві стратегії плотностей потребують історії стакану, якої немає: лише опис, без перевірки й торгівлі.
// Профілі (20.12.2026) — типові налаштування й рівні ризику з довідки конструктора, на який орієнтувався власник: тейк і стоп
// у NATR від входу (у відскоках стоп — від рівня чи лінії), частковий тейк 50 % з беззбитком і трейлінгом, вихід на хибному
// пробої. Чого рушій не вміє (стрічка угод, спред, марк-ціна), того тут немає. Без DOM і мережі. Тести: tests/strat-core.test.js.
(function (root) {
    'use strict';

    const core = () => root.BosCore || (typeof require === 'function' ? require('./bos-core.js') : null);
    const scanCore = () => root.ScanCore || (typeof require === 'function' ? require('./scan-core.js') : null);
    const PROFS = ['calm', 'mid', 'agro'];

    // needs: 'candles' — є перевірка на історії; 'book' — потрібен стакан (лише опис)
    const LIST = Object.freeze([
        { id: 'denBounce', name: 'Відскок від плотності', family: 'book', needs: 'book' },
        { id: 'denBreak', name: 'Пробій плотності', family: 'book', needs: 'book' },
        { id: 'lvlBounce', name: 'Відскок від рівня', family: 'level', needs: 'candles' },
        { id: 'lvlBreak', name: 'Пробій рівня', family: 'level', needs: 'candles' },
        { id: 'trBounce', name: 'Відскок від похилої', family: 'trend', needs: 'candles' },
        { id: 'trBreak', name: 'Пробій похилої', family: 'trend', needs: 'candles' },
        { id: 'impFade', name: 'Затухання імпульсу', family: 'impulse', needs: 'candles' },
        { id: 'impCont', name: 'Продовження імпульсу', family: 'impulse', needs: 'candles' },
        { id: 'dca', name: 'Усереднення (DCA)', family: 'dca', needs: 'candles' },
    ].map(Object.freeze));

    // Числа профілів. Одиниці: tp/sl (стоп за рівнем чи лінією)/slE (стоп від входу)/brk/pierce/fake/trail/trailFrom — у NATR (у стратегіях з unit: 'pct' — у % ціни);
    // zone — % від рівня чи лінії; tf — таймфрейм рівнів і ліній, хв; pr — вершина/западина серед стількох свічок tf у кожен бік;
    // maxAge — хв; part — частка позиції на тейку, % (0 — увесь тейк одразу, без часткового); tmr, pause — хв;
    // range, mv, rise, slPct, tpPct, step, tp, sl (DCA) — %; win, volWin — хв; volX — у скільки разів обсяг більший за середній.
    const P = (calm, mid, agro) => Object.freeze({ calm: Object.freeze(calm), mid: Object.freeze(mid), agro: Object.freeze(agro) });
    const LV = { tf: 5, pause: 1.5, trail: 1.5, trailFrom: 1, tmr: 0 };                  // спільне для рівнів і похилих
    const PROFILES = Object.freeze({
        // плотності: sl — % за рівнем заявки, rr — тейк у стопах; лише наживо (den-live.mjs), на історії не перевірити
        denBounce: P({ wallX: 5, dist: 0.5, sl: 0.15, rr: 2, tmr: 120, pause: 60 }, { wallX: 4, dist: 0.8, sl: 0.2, rr: 1.5, tmr: 90, pause: 30 },
            { wallX: 3, dist: 1.2, sl: 0.25, rr: 1.2, tmr: 60, pause: 15 }),
        denBreak: P({ wallX: 5, eat: 70, sl: 0.3, rr: 2, tmr: 120, pause: 60 }, { wallX: 4, eat: 60, sl: 0.3, rr: 1.5, tmr: 90, pause: 30 },
            { wallX: 3, eat: 50, sl: 0.4, rr: 1.2, tmr: 60, pause: 15 }),
        lvlBounce: P(
            { ...LV, touch: 3, zone: 0.1, pierce: 0.15, sl: 0.4, tp: 1.5, part: 50, minNatr: 0.3 },
            { ...LV, touch: 2, zone: 0.1, pierce: 0.15, sl: 0.5, tp: 2, part: 50, minNatr: 0.3 },
            { ...LV, touch: 1, zone: 0.1, pierce: 0.15, sl: 0.8, tp: 3, part: 0, minNatr: 0.2 }),
        lvlBreak: P(
            { ...LV, touch: 2, brk: 0.3, slE: 0.7, tp: 2, part: 50, fake: 0.2, minNatr: 0.3 },
            { ...LV, touch: 1, brk: 0.3, slE: 1, tp: 3, part: 50, fake: 0.2, minNatr: 0.3 },
            { ...LV, touch: 1, brk: 0.3, slE: 1.5, tp: 4, part: 0, fake: 0.2, minNatr: 0.2 }),
        trBounce: P(
            { ...LV, pr: 4, maxAge: 720, zone: 0.1, pierce: 0.15, sl: 0.4, tp: 1.5, part: 50, minNatr: 0.3 },
            { ...LV, pr: 4, maxAge: 720, zone: 0.1, pierce: 0.15, sl: 0.5, tp: 2, part: 50, minNatr: 0.3 },
            { ...LV, pr: 4, maxAge: 720, zone: 0.1, pierce: 0.15, sl: 0.8, tp: 3, part: 0, minNatr: 0.2 }),
        trBreak: P(
            { ...LV, pr: 4, maxAge: 720, brk: 0.3, slE: 0.7, tp: 2, part: 50, fake: 0.2, minNatr: 0.3 },
            { ...LV, pr: 4, maxAge: 720, brk: 0.3, slE: 1, tp: 3, part: 50, fake: 0.2, minNatr: 0.3 },
            { ...LV, pr: 4, maxAge: 720, brk: 0.3, slE: 1.5, tp: 4, part: 0, fake: 0.2, minNatr: 0.2 }),
        impFade: P(
            { unit: 'pct', range: 57.1, mv: 6.03, win: 119, volX: 2.778, volWin: 20, tpPct: 3, part: 50, slPct: 10, tmr: 720, pause: 60, minNatr: 0.3 },
            { unit: 'pct', range: 57.1, mv: 6.03, win: 119, volX: 2.778, volWin: 20, tpPct: 4, part: 50, slPct: 15, tmr: 1440, pause: 60, minNatr: 0.3 },
            { unit: 'pct', range: 57.1, mv: 6.03, win: 119, volX: 2.778, volWin: 20, tpPct: 6, part: 50, slPct: 20, tmr: 2880, pause: 60, minNatr: 0.2 }),
        impCont: P(
            { unit: 'pct', side: 'long', rise: 80, mv: 3, win: 60, slPct: 4, tpPct: 8, grid: 2, part: 50, trail: 4, trailFrom: 0, trailTp: true, beOff: 0.1, tmr: 1440, pause: 20, minNatr: 0.3 },
            { unit: 'pct', side: 'long', rise: 80, mv: 3, win: 60, slPct: 5, tpPct: 10, grid: 2, part: 50, trail: 5, trailFrom: 0, trailTp: true, beOff: 0.1, tmr: 1440, pause: 20, minNatr: 0.3 },
            { unit: 'pct', side: 'long', rise: 80, mv: 3, win: 60, slPct: 5, tpPct: 15, grid: 2, part: 50, trail: 5, trailFrom: 0, trailTp: true, beOff: 0.1, tmr: 1440, pause: 20, minNatr: 0.2 }),
        // DCA: стопа немає (sl: 0, як у довідці конструктора; власник вирішив 20.12.2026) — угоду закриває тейк
        // або «Макс. час угоди» бота. sl > 0 — стоп від першого входу (рушій це вміє).
        dca: P(
            { side: 'long', so: 5, step: 1.5, stepX: 1.4, volX: 1.5, tp: 1, sl: 0, pause: 1 },
            { side: 'long', so: 8, step: 1, stepX: 1.4, volX: 1.5, tp: 1.2, sl: 0, pause: 1 },
            { side: 'long', so: 10, step: 0.7, stepX: 1.4, volX: 1.5, tp: 1.5, sl: 0, pause: 1 }),
    });
    const STOP_CAP = 5;          // % — стоп не далі від входу (у профілі зі стопом slPct, більшим за 5 %, стеля — сам slPct)
    const FEES = { takerPct: 0.05, makerPct: 0.02, slipPct: 0.02 };

    // Стратегії, якими сервер торгує за сигналом на закритій свічці. DCA — окремо (DCA_ID), стакан — ні.
    const LIVE_IDS = Object.freeze(['lvlBounce', 'lvlBreak', 'trBounce', 'trBreak', 'impFade', 'impCont']);

    // DCA торгує окремим шляхом (без сигналу, драбина лімітних ордерів на біржі): settings.strat.dca = { p, live }
    const DCA_ID = 'dca';
    // Стеля всієї угоди DCA разом із докупівлями, $ (і не більше депозиту бота). Власник дозволив 20.12.2026, щоб «Помірний»
    // і «Агресивний» проходили мінімум біржі: тоді перший ордер піднімається до мінімуму, і збиток може бути більшим за ризик бота.
    const DCA_MAX_USD = 1000;
    // Стратегії від плотностей: торгують лише наживо за стаканом (сервер, den-live.mjs); перевірки на історії немає
    const BOOK_IDS = Object.freeze(['denBounce', 'denBreak']);
    const SAVE_IDS = Object.freeze([...LIVE_IDS, ...BOOK_IDS, DCA_ID]);

    const normProfile = p => (PROFS.includes(p) ? p : 'mid');
    const find = id => LIST.find(x => x.id === id) || null;

    // ---------- Профіль «Свій» (settings.strat[id].own): числа поверх готового профілю p ----------
    // Межі: стоп — не далі STOP_CAP % (крім «Затухання імпульсу»: там стоп аварійний); рівні й лінії вміщаються у вікно сервера (2000 свічок).
    // Частковий тейк і трейлінг є в профілі; сітку й беззбиток окремо задають «Свої виходи».
    const R = (min, max, step, int = false) => Object.freeze({ min, max, step, int });
    // Одиниці — як у PROFILES: відстані до рівня чи лінії й від входу — NATR (zone — % від рівня), імпульси й DCA — %, час — хв.
    const VOLA = { minNatr: R(0.05, 3, 0.05) }, PAUSE = R(0.5, 1440, 0.5), TMR = R(5, 2880, 5, true), TMR0 = R(0, 2880, 5, true), PART = R(0, 100, 5, true);
    const TAKE = { tp: R(0.3, 10, 0.1), part: PART, trail: R(0, 10, 0.1), trailFrom: R(0, 10, 0.1) };
    const REV = { zone: R(0.02, 2, 0.01), pierce: R(0, 2, 0.05) }, REV_OUT = { sl: R(0.1, 5, 0.05), ...TAKE, tmr: TMR0, pause: PAUSE };
    const BRK = { brk: R(0, 3, 0.05) }, BRK_OUT = { slE: R(0.1, 5, 0.05), ...TAKE, fake: R(0, 3, 0.05), tmr: TMR0, pause: PAUSE };
    const LVL = { touch: R(1, 5, 1, true) }, TREND = { pr: R(2, 30, 1, true), maxAge: R(60, 1000, 10, true) };
    const TAIL = { sl: R(0.1, 5, 0.05), rr: R(0.3, 10, 0.1), tmr: TMR, pause: R(1, 1440, 5, true) };
    const DEN = { wallX: R(2, 20, 0.5) }, DEN_TAIL = { ...TAIL, sl: R(0.05, STOP_CAP, 0.05) };
    const IMP = { win: R(5, 1000, 1, true), mv: R(0.5, 50, 0.01) };
    const PARAMS = Object.freeze({
        denBounce: { ...DEN, dist: R(0.1, 3, 0.1), ...DEN_TAIL },
        denBreak: { ...DEN, eat: R(30, 95, 5, true), ...DEN_TAIL },
        lvlBounce: { ...LVL, ...REV, ...VOLA, ...REV_OUT },
        lvlBreak: { ...LVL, ...BRK, ...VOLA, ...BRK_OUT },
        trBounce: { ...TREND, ...REV, ...VOLA, ...REV_OUT },
        trBreak: { ...TREND, ...BRK, ...VOLA, ...BRK_OUT },
        impFade: { range: R(5, 500, 0.1), ...IMP, volX: R(0, 20, 0.01), volWin: R(5, 240, 1, true), ...VOLA,
            tpPct: R(0.3, 50, 0.1), part: PART, slPct: R(1, 50, 0.5), tmr: TMR, pause: R(1, 1440, 1, true) },
        impCont: { rise: R(3, 500, 1), ...IMP, ...VOLA, slPct: R(0.3, STOP_CAP, 0.1), tpPct: R(0.5, 100, 0.5), part: PART,
            trail: R(0, 20, 0.5), tmr: TMR, pause: R(1, 1440, 1, true) },
        dca: { so: R(1, 10, 1, true), step: R(0.2, 10, 0.1), stepX: R(1, 2, 0.05), volX: R(1, 2.5, 0.05), tp: R(0.3, 10, 0.1), sl: R(0, 50, 1),
            pause: R(1, 1440, 1, true) },
    });
    const paramOf = (id, k) => (PARAMS[id] && Object.hasOwn(PARAMS[id], k) ? PARAMS[id][k] : null);
    // Лише відомі числа, у межах і відмінні від профілю; немає жодного — null
    function normOwn(id, p, raw) {
        if (!PARAMS[id] || !raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
        const base = PROFILES[id][normProfile(p)], out = {};
        for (const [k, q] of Object.entries(PARAMS[id])) {
            const n = Object.hasOwn(raw, k) ? fin(raw[k]) : null;
            if (n === null) continue;
            const v = Math.min(q.max, Math.max(q.min, q.int ? Math.round(n) : +n.toFixed(3)));
            if (v !== base[k]) out[k] = v;
        }
        return Object.keys(out).length ? out : null;
    }
    // Числа стратегії: x — назва профілю або налаштування { p, own }
    function profile(id, x) {
        if (!PROFILES[id]) return null;
        const o = x && typeof x === 'object' ? x : { p: x }, base = PROFILES[id][normProfile(o.p)], own = normOwn(id, o.p, o.own);
        return own ? { ...base, ...own } : base;
    }
    const canRun = id => !!find(id) && find(id).needs === 'candles';

    // Свої монети стратегії (будь-які пари USDT біржі, до STRAT_SYMS_MAX): null — немає, тоді торгує на парах бота
    const STRAT_SYMS_MAX = 20;
    const SYM_RE = /^[A-Z0-9]{2,20}USDT$/;
    function normSyms(v) {
        if (!Array.isArray(v)) return null;
        const out = [...new Set(v.filter(x => typeof x === 'string').map(x => x.trim().toUpperCase()).filter(x => SYM_RE.test(x)))].slice(0, STRAT_SYMS_MAX);
        return out.length ? out : null;
    }
    const symsFor = (x, botSyms) => (x && x.syms && x.syms.length ? x.syms : botSyms);

    // Налаштування торгівлі каталогом із бази (settings.strat): { id: { p, live, own?, syms?, exits?, scan? } }; невідоме відкидається, live — лише строго true
    function normLive(raw) {
        const o = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {}, out = {};
        for (const id of SAVE_IDS) {
            const x = o[id];
            if (!x || typeof x !== 'object') continue;
            const syms = normSyms(x.syms);
            const exits = id !== DCA_ID ? normExits(x.exits) : null;
            const scan = x.scan ? scanCore().normScan(x.scan, { market: id !== DCA_ID }) : null;   // «Де шукати» (scan-core.js)
            const own = normOwn(id, x.p, x.own);
            out[id] = { p: normProfile(x.p), live: x.live === true, ...(own ? { own } : {}), ...(syms ? { syms } : {}), ...(exits ? { exits } : {}), ...(scan ? { scan } : {}) };
        }
        return out;
    }
    const liveList = raw => Object.entries(normLive(raw)).filter(([, x]) => x.live)
        .map(([id, x]) => ({ id, p: x.p, ...(x.own ? { own: x.own } : {}), syms: x.syms || null, ...(x.exits ? { exits: x.exits } : {}), ...(x.scan ? { scan: x.scan } : {}) }));

    // ---------- Свої виходи (settings.strat[id].exits): замість виходів профілю, для всіх стратегій, крім DCA ----------
    // Відстані від ціни входу: { v, u }, u — 'pct' (% ціни), 'natr' (× NATR), 'tick' (кроків ціни біржі), для тейка ще 'rr' (у стопах).
    // sl: null — стоп за структурою стратегії (рівень, лінія, заявка); tr: null — без трейлінгу; be: 0 — без беззбитку, N — після N-го тейка;
    // grid — тейків сіткою до тейка, gridPct — яку частку позиції вони закривають (решту — стоп, трейлінг або таймер); tmr: 0 — без таймера.
    const EXIT_BOUNDS = { pct: [0.05, 20], natr: [0.1, 50], tick: [1, 10000], rr: [0.2, 20] };
    const EXITS_DEFAULT = Object.freeze({ on: true, sl: null, tp: Object.freeze({ v: 2, u: 'rr' }), grid: 1, gridPct: 100, be: 0, beOff: 0.05,
        tr: null, trFrom: Object.freeze({ v: 2, u: 'natr' }), tmr: 0 });
    const fin = v => (typeof v === 'number' && Number.isFinite(v) ? v : typeof v === 'string' && v.trim() !== '' && Number.isFinite(+v) ? +v : null);
    const clampN = (v, lo, hi, d) => { const n = fin(v); return n === null ? d : Math.min(hi, Math.max(lo, n)); };
    function normDist(raw, units) {
        if (!raw || typeof raw !== 'object' || !units.includes(raw.u) || fin(raw.v) === null) return null;
        const [lo, hi] = EXIT_BOUNDS[raw.u];
        return { v: Math.min(hi, Math.max(lo, fin(raw.v))), u: raw.u };
    }
    function normExits(raw) {
        if (!raw || typeof raw !== 'object' || raw.on !== true) return null;
        const D = EXITS_DEFAULT, grid = Math.round(clampN(raw.grid, 1, 10, D.grid));
        const sl = normDist(raw.sl, ['pct', 'natr', 'tick']);
        if (sl && sl.u === 'pct') sl.v = Math.min(STOP_CAP, sl.v);                       // стоп не далі STOP_CAP % (як і для профілів)
        return { on: true, sl, tp: normDist(raw.tp, ['pct', 'natr', 'tick', 'rr']) || { ...D.tp },
            grid, gridPct: Math.round(clampN(raw.gridPct, 10, 100, D.gridPct)), be: Math.min(grid, Math.round(clampN(raw.be, 0, 10, D.be))),
            beOff: clampN(raw.beOff, 0, 5, D.beOff), tr: normDist(raw.tr, ['pct', 'natr', 'tick']),
            trFrom: normDist(raw.trFrom, ['pct', 'natr', 'tick']) || { ...D.trFrom }, tmr: Math.round(clampN(raw.tmr, 0, 10080, D.tmr)) };
    }
    // Відстань у ціні; NaN — не порахувати (тіки без кроку ціни)
    function distPx(d, entry, u, tick, stopDist) {
        if (d.u === 'pct') return entry * d.v / 100;
        if (d.u === 'natr') return d.v * u;
        if (d.u === 'tick') return tick > 0 ? d.v * tick : NaN;
        return d.v * stopDist;
    }
    // Крок ціни за свічками (на історії біржа його не дає): найбільший спільний дільник цін у межах десяткових знаків
    function tickOf(c) {
        const vals = [];
        for (let i = 0; i < c.t.length && vals.length < 4000; i++) vals.push(c.o[i], c.h[i], c.l[i], c.c[i]);
        let k = 0;
        for (const v of vals) while (k < 8 && Math.abs(v * 10 ** k - Math.round(v * 10 ** k)) > 1e-6 * Math.max(1, Math.abs(v) * 10 ** k) * 1e-3) k++;
        const gcd = (a, b) => { while (b) [a, b] = [b, a % b]; return a; };
        let g = 0;
        for (const v of vals) { g = gcd(g, Math.round(v * 10 ** k)); if (g === 1) break; }
        return g > 0 ? g / 10 ** k : 0;
    }

    // Параметри ведення угоди для BosCore.tradeStep: усе, чого профіль не вмикає, вимкнено.
    // exits (normExits) + план угоди p (+ крок ціни tick) — свої виходи замість профілю; відстані переводяться в NATR угоди (p.u).
    // Без своїх виходів — профіль: частковий тейк (part %) закриває частину позиції, далі беззбиток (зсув beOff %) і трейлінг.
    function mgOpt(pr, exits, p, tick) {
        if (exits && p) {
            const dx = d => distPx(d, p.entry, p.u, tick, Math.abs(p.entry - p.stop)) / p.u;
            const tr = exits.tr ? dx(exits.tr) : NaN, from = exits.tr ? dx(exits.trFrom) : NaN;
            return Object.assign({}, core().DEFAULTS, FEES, {
                grid: exits.grid, gridPct: exits.gridPct, gridLevels: false, shares: null,
                beAfter: exits.be, beOff: exits.beOff, beMove: Infinity, stepStop: false,
                trailNatr: tr > 0 ? tr : Infinity, trailFrom: tr > 0 && from >= 0 ? from : Infinity, trailAfterTp: false,
                fakeNatr: Infinity, fakeMin: -1, obMin: Infinity, boxMin: Infinity,
                timerMin: exits.tmr || Infinity, optimistic: false,
            });
        }
        return Object.assign({}, core().DEFAULTS, FEES, {
            grid: pr.grid || 1, gridPct: pr.part || 100, gridLevels: false, shares: null,
            beAfter: pr.part ? 1 : 0, beOff: pr.beOff || 0, beMove: Infinity, stepStop: false,
            trailNatr: pr.trail || Infinity, trailFrom: pr.trail ? pr.trailFrom : Infinity, trailAfterTp: !!pr.trailTp,
            fakeNatr: pr.fake || Infinity, fakeMin: pr.fake ? Infinity : -1, obMin: Infinity, boxMin: Infinity,
            timerMin: pr.tmr || Infinity, optimistic: false,
        });
    }

    // Обсяг закритої свічки k у скільки разів більший за середній за n свічок перед нею
    function volLast(c, k, n) {
        if (k - n < 0) return 0;
        let b = 0;
        for (let j = k - n; j < k; j++) b += c.v[j];
        return b > 0 ? c.v[k] / (b / n) : 0;
    }
    // Свічка йде в бік угоди (не входимо проти поточної свічки)
    const withCandle = (c, k, d) => (c.c[k] - c.o[k]) * d > 0;

    // ---------- Рівні (горизонтальні, з п'ятихвилинних свічок) ----------
    function levelState(pr) {
        return { levels: core().makeLevels({ pivot: 60, maxAge: 720, merge: 0.3, zakol: pr.pierce || 0.3,
            levelTfs: [pr.tf], pivotTf: 10, minTouches: 1 }) };
    }
    const levelUpd = (c, i, st) => st.levels.update(c, i, st.natr[i]);

    // Відскок: свічка торкнулась рівня (у межах zone %), не проколола його глибше pierce і закрилась у бік відскоку.
    // Стоп — sl за рівнем, тейк — tp від входу.
    function lvlBounce(c, k, st, pr) {
        const x = c.c[k], u = st.natr[k] / 100 * x;
        let best = null;
        for (const L of st.levels.list) {
            if (L.touches < pr.touch) continue;
            const d = L.p > x ? -1 : 1, z = L.p * pr.zone / 100;            // опір над ціною → Short, підтримка під нею → Long
            const near = d < 0 ? c.h[k] >= L.p - z : c.l[k] <= L.p + z;
            const whole = d < 0 ? c.h[k] <= L.p + pr.pierce * u : c.l[k] >= L.p - pr.pierce * u;
            const fresh = d < 0 ? c.h[k - 1] < L.p - z : c.l[k - 1] > L.p + z;
            if (!near || !whole || !fresh || !withCandle(c, k, d)) continue;
            if (best && Math.abs(best.level - x) <= Math.abs(L.p - x)) continue;
            best = { dir: d, stop: L.p - d * pr.sl * u, tp: pr.tp, level: L.p };
        }
        return best;
    }

    // Пробій: закриття пройшло рівень на brk NATR, свічка — у бік пробою. Стоп — sl від входу, тейк — tp від входу,
    // аварійний вихід — повернення за рівень на fake NATR.
    function lvlBreak(c, k, st, pr) {
        const x = c.c[k], px = c.c[k - 1], u = st.natr[k] / 100 * x;
        for (const L of st.levels.list) {
            if (L.touches < pr.touch) continue;
            if (px <= L.p && x >= L.p + pr.brk * u && withCandle(c, k, 1)) return { dir: 1, slE: pr.slE, tp: pr.tp, level: L.p, ref: x };
            if (px >= L.p && x <= L.p - pr.brk * u && withCandle(c, k, -1)) return { dir: -1, slE: pr.slE, tp: pr.tp, level: L.p, ref: x };
        }
        return null;
    }

    // ---------- Похилі лінії: через дві останні вершини (спадні) або западини (висхідні) п'ятихвилинних свічок ----------
    const KEEP_PIVOTS = 6;
    function trendState() { return { ph: [], pl: [], H: [], Lo: [], hi: [], li: [], cur: null, bh: -Infinity, bl: Infinity, bhi: -1, bli: -1 }; }
    // Свічка tf складається з хвилинних; коли вона закрилась — перевіряємо вершину/западину на pr свічок tf у кожен бік.
    // Точка лінії — хвилинна свічка, на якій була крайня ціна.
    function trendUpd(c, i, st, pr) {
        const b = Math.floor(c.t[i] / pr.tf);
        if (st.cur !== b) { st.bh = -Infinity; st.bl = Infinity; st.cur = b; }
        if (c.h[i] > st.bh) { st.bh = c.h[i]; st.bhi = i; }
        if (c.l[i] < st.bl) { st.bl = c.l[i]; st.bli = i; }
        if ((c.t[i] + 1) % pr.tf !== 0) return;
        st.H.push(st.bh); st.Lo.push(st.bl); st.hi.push(st.bhi); st.li.push(st.bli);
        const r = pr.pr, last = st.H.length - 1, j = last - r;
        if (j < r) return;
        let hi = true, lo = true;
        for (let q = j - r; q <= last; q++) {
            if (q === j) continue;
            if (st.H[q] >= st.H[j]) hi = false;
            if (st.Lo[q] <= st.Lo[j]) lo = false;
            if (!hi && !lo) break;
        }
        if (hi) { st.ph.push({ i: st.hi[j], p: st.H[j] }); if (st.ph.length > KEEP_PIVOTS) st.ph.shift(); }
        if (lo) { st.pl.push({ i: st.li[j], p: st.Lo[j] }); if (st.pl.length > KEEP_PIVOTS) st.pl.shift(); }
        if (st.H.length > 4 * r + 8) { const cut = st.H.length - (2 * r + 4); for (const a of [st.H, st.Lo, st.hi, st.li]) a.splice(0, cut); }
    }
    // Лінія на свічці k: { at(j) } або null. up = 1 — лінія опору по вершинах (спадна), −1 — підтримки по западинах (висхідна).
    // Лінія дійсна, якщо від другої точки до k−1 жодне закриття не вийшло за неї.
    function lineAt(c, k, st, pr, up) {
        const pts = up > 0 ? st.ph : st.pl;
        if (pts.length < 2) return null;
        const a = pts[pts.length - 2], b = pts[pts.length - 1];
        if ((b.p - a.p) * up >= 0 || k - a.i > pr.maxAge || b.i >= k) return null;
        const s = (b.p - a.p) / (b.i - a.i), at = j => b.p + s * (j - b.i);
        for (let j = b.i + 1; j < k; j++) if ((c.c[j] - at(j)) * up > 0) return null;
        return { at };
    }

    // Відскок: свічка торкнулась лінії (у межах zone %), не проколола глибше pierce і закрилась у бік відскоку.
    // Стоп — sl за значенням лінії на свічці сигналу, тейк — tp від входу.
    function trBounce(c, k, st, pr) {
        const x = c.c[k], u = st.natr[k] / 100 * x;
        for (const up of [1, -1]) {
            const ln = lineAt(c, k, st, pr, up);
            if (!ln) continue;
            const v = ln.at(k), d = -up, z = v * pr.zone / 100, ext = up > 0 ? c.h[k] : c.l[k], prevExt = up > 0 ? c.h[k - 1] : c.l[k - 1];
            const near = (ext - (v - up * z)) * up >= 0;
            const whole = (ext - (v + up * pr.pierce * u)) * up <= 0;
            const fresh = (prevExt - (ln.at(k - 1) - up * ln.at(k - 1) * pr.zone / 100)) * up < 0;
            if (near && whole && fresh && withCandle(c, k, d)) return { dir: d, stop: v + up * pr.sl * u, tp: pr.tp, level: v };
        }
        return null;
    }

    function trBreak(c, k, st, pr) {
        const x = c.c[k], u = st.natr[k] / 100 * x;
        for (const up of [1, -1]) {
            const ln = lineAt(c, k, st, pr, up);
            if (!ln) continue;
            const v = ln.at(k);
            if ((c.c[k - 1] - ln.at(k - 1)) * up <= 0 && (x - v) * up >= pr.brk * u && withCandle(c, k, up)) return { dir: up, slE: pr.slE, tp: pr.tp, level: v, ref: x };
        }
        return null;
    }

    // ---------- Імпульс ----------
    const DAY = 1440;
    function dayRange(c, k) {
        let lo = Infinity, hi = -Infinity;
        for (let j = k - DAY + 1; j <= k; j++) { if (c.l[j] < lo) lo = c.l[j]; if (c.h[j] > hi) hi = c.h[j]; }
        return { lo, hi };
    }
    // Затухання: монета за добу пройшла від мінімуму до максимуму не менше range %, за win хв ціна змінилась на mv %,
    // обсяг свічки у volX разів більший за середній за volWin хв → вхід проти руху. Тейк tpPct % (частина), решта — до таймера,
    // аварійний стоп slPct % від входу.
    function impFade(c, k, st, pr) {
        if (k < DAY || k - pr.win < 0) return null;
        const x = c.c[k], mv = (x / c.c[k - pr.win] - 1) * 100;
        if (Math.abs(mv) < pr.mv || volLast(c, k, pr.volWin) < pr.volX) return null;
        const { lo, hi } = dayRange(c, k);
        if ((hi / lo - 1) * 100 < pr.range) return null;
        const d = mv > 0 ? -1 : 1;
        return { dir: d, stopPct: pr.slPct, tpPct: pr.tpPct, level: x, ref: x };
    }

    // Продовження: ціна вже на rise % вище мінімуму доби (для шорту — нижче максимуму) і за win хв пройшла ще mv % за рухом →
    // вхід за рухом. Тейки сіткою від входу, після першого — беззбиток і трейлінг, стоп slPct %.
    function impCont(c, k, st, pr) {
        if (k < DAY || k - pr.win < 0) return null;
        const { lo, hi } = dayRange(c, k);
        const x = c.c[k], mv = (x / c.c[k - pr.win] - 1) * 100, both = pr.side === 'both';
        const d = (x / lo - 1) * 100 >= pr.rise && mv >= pr.mv ? 1 : both && (1 - x / hi) * 100 >= pr.rise && -mv >= pr.mv ? -1 : 0;
        if (!d) return null;
        return { dir: d, stopPct: pr.slPct, tpPct: pr.tpPct, level: d > 0 ? lo : hi, ref: x };
    }

    const SIG = {
        lvlBounce: { sig: lvlBounce, init: levelState, upd: levelUpd },
        lvlBreak: { sig: lvlBreak, init: levelState, upd: levelUpd },
        trBounce: { sig: trBounce, init: trendState, upd: trendUpd },
        trBreak: { sig: trBreak, init: trendState, upd: trendUpd },
        impFade: { sig: impFade },
        impCont: { sig: impCont },
    };

    // Сигнал + ціна входу → план угоди у формі BosCore (або null: стоп чи тейк уже позаду).
    // u — одиниця відстаней ведення угоди (трейлінг, хибний пробій): NATR у ціні, а в профілях з unit: 'pct' — 1 % ціни входу
    // (зі своїми виходами — завжди NATR). Стоп: stopPct % від входу, slE NATR від входу або готова ціна stop; тейк: tpPct %
    // або tp NATR від входу, або rr стопів (плотності); сітка — рівно до тейка.
    // exits (normExits) — свої стоп, тейк і сітка замість профілю; tick — крок ціни (для відстаней у тіках)
    function plan(i, sg, entry, natr, pr, exits, tick) {
        if (!(entry > 0)) return null;
        // стоп і тейк від входу: якщо ціна з моменту сигналу (ref) уже пройшла стоп чи тейк, порахований від ціни сигналу, — угоди немає
        if (sg.ref > 0 && (sg.slE !== undefined || sg.stopPct)) {
            const r = plan(i, { ...sg, ref: 0 }, sg.ref, natr, pr, exits, tick);
            if (!r || (entry - r.stop) * sg.dir <= 0 || !exits && (r.target - entry) * sg.dir <= 0) return null;
        }
        const d = sg.dir, un = natr / 100 * entry, u = !exits && pr.unit === 'pct' ? entry / 100 : un, cap = !exits && pr.slPct ? Math.max(STOP_CAP, pr.slPct) : STOP_CAP;
        let stop = sg.stopPct ? entry * (1 - d * sg.stopPct / 100) : sg.slE !== undefined ? entry - d * sg.slE * un : sg.stop;
        if (exits && exits.sl) stop = entry - d * distPx(exits.sl, entry, un, tick, 0);
        if (!isFinite(stop) || !((entry - stop) * d > 0)) return null;
        if (Math.abs(entry - stop) > cap / 100 * entry) stop = entry - d * cap / 100 * entry;
        const target = exits ? entry + d * distPx(exits.tp, entry, un, tick, Math.abs(entry - stop))
            : sg.tpPct ? entry * (1 + d * sg.tpPct / 100) : sg.tp !== undefined ? entry + d * sg.tp * un : entry + d * sg.rr * Math.abs(entry - stop);
        if (!isFinite(target) || !((target - entry) * d > 0)) return null;
        const n = exits ? exits.grid : pr.grid || 1, takes = [];
        for (let q = 1; q <= n; q++) takes.push(entry + (target - entry) * q / n);
        return { i, dir: d, entry, stop, target, takes, level: sg.level !== undefined ? sg.level : entry, cas: [], natr, u };
    }

    // Угоди стратегії на історії однієї монети. c — { t, o, h, l, c, v } (t — хвилини), from/to — межі входів (хв).
    // Сигнал на кожній закритій свічці (null — немає). Стан (рівні, лінії) залежить лише від свічок, не від угод,
    // тому перевірка на історії і сервер бачать однакові сигнали. scan(...)[k] — лише з даних 0…k.
    function scan(id, c, prof) {
        const S = SIG[id], pr = profile(id, prof), n = c.t.length, out = new Array(n).fill(null);
        if (!S) return { out, natr: null };
        const st = Object.assign({ natr: core().natrSeries(c, 14, 5) }, S.init ? S.init(pr) : {});
        for (let i = 0; i < n; i++) {
            if (i > 0 && st.natr[i] >= pr.minNatr) out[i] = S.sig(c, i, st, pr);
            if (S.upd) S.upd(c, i, st, pr);
        }
        return { out, natr: st.natr, st };
    }

    // Чого стратегія чекає після останньої закритої свічки (розділ «Сторожить»): { k, ... } — код і числа, текст складає сторінка.
    // level / line — найближчий рівень чи лінія: p — ціна, d — відстань у %, dir — куди був би вхід (0 — в обидва боки)
    const near = (x, list) => list.map(q => ({ ...q, d: +(Math.abs(q.p / x - 1) * 100).toFixed(2) })).sort((a, b) => a.d - b.d)[0] || null;
    function watchOf(id, c, st, pr) {
        const k = c.t.length - 1, x = c.c[k], natr = st.natr[k], r1 = v => +v.toFixed(1);
        if (!(natr >= pr.minNatr)) return { k: 'calm', now: +(natr || 0).toFixed(2), need: pr.minNatr };
        if (st.levels) {
            const L = near(x, st.levels.list.filter(q => q.touches >= pr.touch).map(q => ({ p: q.p, dir: (q.p > x ? 1 : -1) * (id === 'lvlBreak' ? 1 : -1) })));
            return L ? { k: 'level', ...L } : { k: 'nolevel' };
        }
        if (st.ph) {
            const L = near(x, [1, -1].map(up => ({ up, ln: lineAt(c, k + 1, st, pr, up) })).filter(q => q.ln).map(q => ({ p: q.ln.at(k + 1), dir: id === 'trBreak' ? q.up : -q.up })));
            return L ? { k: 'line', ...L } : { k: 'noline' };
        }
        // імпульси: доба свічок, розмах доби («Затухання») або відстань від мінімуму доби («Продовження»), потім рух за win хв у %
        if (k < DAY) return { k: 'short' };
        const { lo, hi } = dayRange(c, k);
        if (id === 'impFade' && (hi / lo - 1) * 100 < pr.range) return { k: 'range', now: r1((hi / lo - 1) * 100), need: pr.range };
        if (id === 'impCont') {
            const now = pr.side === 'both' ? Math.max((x / lo - 1) * 100, (1 - x / hi) * 100) : (x / lo - 1) * 100;
            if (now < pr.rise) return { k: 'rise', now: r1(now), need: pr.rise };
        }
        const s = Math.max(0, k - pr.win);
        return { k: 'movePct', now: r1(Math.abs(x / c.c[s] - 1) * 100), need: pr.mv, win: pr.win };
    }
    // Сигнал на останній закритій свічці (sig або null) разом із тим, чого стратегія чекає далі
    function liveState(id, c, prof) {
        if (!canRun(id) || !SIG[id] || c.t.length < 3) return null;
        const { out, natr, st } = scan(id, c, prof), k = c.t.length - 1;
        return { sig: out[k], natr: natr[k], watch: watchOf(id, c, st, profile(id, prof)) };
    }

    // Угоди стратегії на історії однієї монети. c — { t, o, h, l, c, v } (t — хвилини), from/to — межі входів (хв).
    // Одна угода за раз; сигнал на свічці i → вхід за відкриттям i+1; після угоди — пауза pause хв.
    // exits — свої виходи (normExits); крок ціни для тіків оцінюється за свічками (tickOf)
    function run(id, c, prof, from = -Infinity, to = Infinity, exits = null) {
        if (!canRun(id)) return [];
        const pr = profile(id, prof);
        if (id === 'dca') return runDca(c, pr, from, to);
        const tick = exits ? tickOf(c) : 0;
        const B = core(), n = c.t.length, trades = [], { out: sigs, natr } = scan(id, c, prof);
        const inRange = i => c.t[i] >= from && c.t[i] < to;
        let ts = null, pauseUntil = -Infinity, opt = mgOpt(pr);
        for (let i = 1; i < n; i++) {
            const sg = sigs[i - 1];
            if (!ts && sg && inRange(i - 1) && inRange(i) && c.t[i - 1] >= pauseUntil) {
                const p = plan(i, sg, c.o[i], natr[i - 1], pr, exits, tick);
                if (p) { opt = mgOpt(pr, exits, p, tick); ts = B.openTrade(p, opt); }
            }
            if (ts && B.tradeStep(ts, c, i, opt)) finish();
        }
        if (ts) finish();
        return trades;

        function finish() {
            const p = ts.p, r = B.closeTrade(ts, c, opt);
            trades.push({ t: c.t[p.i], tx: c.t[r.exitI], dir: p.dir, entry: p.entry, stop: p.stop, target: p.target, natr: p.natr, ...r });
            pauseUntil = c.t[r.exitI] + pr.pause;
            ts = null;
        }
    }

    // Наживо: сигнал на останній закритій свічці c (n−1); вхід — ринком зараз. Пауза й одна угода на монету — на боці сервера.
    // Повертає { sig, natr } або null. Для DCA і стратегій стакану — null (у DCA вхід без сигналу, коли угоди немає).
    function liveSignal(id, c, prof) {
        const L = liveState(id, c, prof);
        return L && L.sig ? { sig: L.sig, natr: L.natr } : null;
    }

    // ---------- DCA: перший ордер ринком, страхувальні — лімітами нижче (для Short — вище), тейк від середньої ціни ----------
    // Відступ k-го страхувального ордера від першого входу: step × (1 + stepX + … + stepX^(k−1)) %; обсяг — volX^(k−1) від першого
    // (перший страхувальний — як перший ордер, далі кожен у volX разів більший).
    // Песимістично: у свічці, де добрано ордер, тейк від нової середньої перевіряється вже з наступної; стоп — раніше за тейк.
    // Результат угоди — у % від усього бюджету угоди (перший ордер + усі страхувальні).
    function dcaLadder(pr) {
        const out = [];
        let dev = 0, inc = pr.step;
        for (let k = 1; k <= pr.so; k++) { dev += inc; inc *= pr.stepX; out.push({ dev, v: Math.pow(pr.volX, k - 1) }); }
        return out;
    }
    function runDca(c, pr, from, to) {
        const n = c.t.length, d = pr.side === 'short' ? -1 : 1, lad = dcaLadder(pr), trades = [];
        const budget = 1 + lad.reduce((a, x) => a + x.v, 0);
        let deal = null, pauseUntil = -Infinity;
        for (let i = 0; i < n; i++) {
            if (!deal) {
                if (c.t[i] >= from && c.t[i] < to && c.t[i] >= pauseUntil) deal = { i, e0: c.o[i], buys: [{ p: c.o[i], v: 1, fee: FEES.takerPct }] };
                if (deal) { if (exitBar(i, true)) close(); }
                continue;
            }
            if (exitBar(i, false)) close();
        }
        if (deal) { deal.exit = c.c[n - 1]; deal.reason = 'end'; deal.exitI = n - 1; deal.fee = FEES.takerPct; close(); }
        return trades;

        function avg() { const v = deal.buys.reduce((a, b) => a + b.v, 0); return v / deal.buys.reduce((a, b) => a + b.v / b.p, 0); }
        // Свічка i: стоп / тейк / добір. first — свічка входу: лише за закриттям (як у BosCore.tradeStep).
        function exitBar(i, first) {
            const lo = first ? c.c[i] : d > 0 ? c.l[i] : c.h[i], hi = first ? c.c[i] : d > 0 ? c.h[i] : c.l[i];
            const slPx = pr.sl > 0 ? deal.e0 * (1 - d * pr.sl / 100) : NaN;
            if (!isNaN(slPx) && (lo - slPx) * d <= 0) return set(first ? c.c[i] : slPx, 'sl', FEES.takerPct, i);
            const tp = avg() * (1 + d * pr.tp / 100);
            let added = false;
            for (const x of lad.slice(deal.buys.length - 1)) {
                const px = deal.e0 * (1 - d * x.dev / 100);
                if ((lo - px) * d > 0 || (!isNaN(slPx) && (px - slPx) * d <= 0)) break;
                deal.buys.push({ p: first ? c.c[i] : px, v: x.v, fee: FEES.makerPct }); added = true;
            }
            if (!added && (hi - tp) * d >= 0) return set(first ? c.c[i] : tp, 'tp', FEES.makerPct, i);
            return false;
        }
        function set(px, reason, fee, i) { deal.exit = px; deal.reason = reason; deal.fee = fee; deal.exitI = i; return true; }
        function close() {
            const pnl = deal.buys.reduce((a, b) => a + b.v * ((deal.exit / b.p - 1) * d * 100 - b.fee - deal.fee), 0);
            trades.push({ t: c.t[deal.i], tx: c.t[deal.exitI], dir: d, entry: avg(), stop: pr.sl > 0 ? deal.e0 * (1 - d * pr.sl / 100) : null,
                target: avg() * (1 + d * pr.tp / 100), ret: pnl / budget, fills: deal.buys.length - 1, reason: deal.reason, exitI: deal.exitI });
            pauseUntil = c.t[deal.exitI] + pr.pause;
            deal = null;
        }
    }

    // Угода DCA наживо: страхувальні ордери лише до стопу (як у runDca), бюджет усієї угоди — за ризиком бота:
    // найгірший випадок (добрано всі ордери, потім стоп) коштує не більше deposit × riskPct %, і не більше cap $.
    // Сервер (dca-live.mjs, dcaEntrySize) може підняти бюджет до мінімуму біржі в межах DCA_MAX_USD — тоді збиток більший.
    // Повертає { rungs: [{ k, dev, v }], sumV, lossFrac, budget, first } (first — сума першого ордера, $).
    function dcaSize(pr, deposit, riskPct, cap) {
        const sl = pr.sl / 100, rungs = dcaLadder(pr).map((x, j) => ({ k: j + 1, dev: x.dev, v: x.v })).filter(x => !(pr.sl > 0) || x.dev < pr.sl);
        const sumV = 1 + rungs.reduce((a, x) => a + x.v, 0);
        const loss = pr.sl > 0 ? sl + rungs.reduce((a, x) => a + x.v * (1 - (1 - sl) / (1 - x.dev / 100)), 0) : sumV;
        const lossFrac = loss / sumV;
        const budget = Math.min(cap, deposit * riskPct / 100 / lossFrac);
        return { rungs, sumV, lossFrac, budget, first: Math.floor(budget / sumV * 100) / 100 };
    }

    // Свічки Bybit v5 ([start, open, high, low, close, volume, turnover], будь-який порядок, кілька сторінок) → масиви для run:
    // t — хвилини Unix, v — обіг у $; свічка, що ще формується (start + 1 хв > now), і дублікати відкидаються
    function columns(list, now) {
        const seen = new Set();
        const rows = (list || []).map(k => [+k[0], +k[1], +k[2], +k[3], +k[4], +k[6]])
            .filter(r => Number.isFinite(r[0]) && r[4] > 0 && r[0] + 60e3 <= now && !seen.has(r[0]) && seen.add(r[0]))
            .sort((a, b) => a[0] - b[0]);
        const n = rows.length, c = { t: new Float64Array(n), o: new Float64Array(n), h: new Float64Array(n), l: new Float64Array(n), c: new Float64Array(n), v: new Float64Array(n) };
        rows.forEach((r, i) => { c.t[i] = r[0] / 60e3; c.o[i] = r[1]; c.h[i] = r[2]; c.l[i] = r[3]; c.c[i] = r[4]; c.v[i] = r[5]; });
        return c;
    }

    // Підсумки перевірки: як у «Зламі структури» (сума на угоду stake, депозит deposit)
    const summary = (trades, stake = 100, deposit = 1000) => core().stats(trades, stake, deposit);

    const api = { LIST, LIVE_IDS, BOOK_IDS, DCA_ID, DCA_MAX_USD, SAVE_IDS, STRAT_SYMS_MAX, normSyms, symsFor, dcaSize, PROFILES, PROFS, STOP_CAP, normLive, liveList, mgOpt, normExits, EXITS_DEFAULT, tickOf, normProfile, profile, PARAMS, paramOf, normOwn, canRun, run, scan, liveSignal, liveState, plan, summary, columns, dcaLadder, signals: SIG };
    if (typeof module !== 'undefined' && module.exports) module.exports = api;
    else root.StratCore = api;
})(typeof window !== 'undefined' ? window : globalThis);
