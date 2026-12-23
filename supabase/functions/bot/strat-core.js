// Каталог стратегій бота Scope: сигнали на хвилинних свічках, три профілі ризику на кожну стратегію і перевірка на історії.
// Сигнал рахується за ЗАКРИТОЮ свічкою, вхід — ринком за відкриттям наступної (так само й наживо: сигнал на останній
// закритій свічці, вхід зараз). Ведення угоди (стоп, тейки сіткою, беззбиток, трейлінг, таймер) — той самий код, що
// й у стратегії «Злам структури» (BosCore.openTrade / tradeStep / closeTrade), тож історія і сервер не розходяться.
// Рівні — BosCore.makeLevels, NATR — BosCore.natrSeries (ATR(14) п'ятихвилинних свічок у % ціни).
// Дві стратегії плотностей потребують історії стакану, якої немає: лише опис, без перевірки й торгівлі.
// Профілі — наші власні набори чисел, не підібрані під історію. Без DOM і мережі. Тести: tests/strat-core.test.js.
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

    // Числа профілів. Одиниці: zone/back/brk/sl/mv — у NATR; rr — тейк у стопах; tmr, pause — хв; pivot/pr/maxAge/win — свічки 1 хв;
    // rise, slPct, step, tp, sl (DCA) — %; volX — у скільки разів обсяг більший за звичайний (0 — без фільтра); grid — тейків сіткою.
    const P = (calm, mid, agro) => Object.freeze({ calm: Object.freeze(calm), mid: Object.freeze(mid), agro: Object.freeze(agro) });
    const PROFILES = Object.freeze({
        // плотності: sl — % за рівнем заявки, rr — тейк у стопах; лише наживо (den-live.mjs), на історії не перевірити
        denBounce: P({ wallX: 5, dist: 0.5, sl: 0.15, rr: 2, tmr: 120, pause: 60 }, { wallX: 4, dist: 0.8, sl: 0.2, rr: 1.5, tmr: 90, pause: 30 },
            { wallX: 3, dist: 1.2, sl: 0.25, rr: 1.2, tmr: 60, pause: 15 }),
        denBreak: P({ wallX: 5, eat: 70, sl: 0.3, rr: 2, tmr: 120, pause: 60 }, { wallX: 4, eat: 60, sl: 0.3, rr: 1.5, tmr: 90, pause: 30 },
            { wallX: 3, eat: 50, sl: 0.4, rr: 1.2, tmr: 60, pause: 15 }),
        lvlBounce: P(
            { pivot: 120, maxAge: 720, touch: 2, zone: 0.2, back: 0.3, sl: 0.5, rr: 2, grid: 2, be: 1, tmr: 240, pause: 60, minNatr: 0.3 },
            { pivot: 60, maxAge: 720, touch: 1, zone: 0.3, back: 0.2, sl: 0.4, rr: 1.5, grid: 2, be: 1, tmr: 180, pause: 30, minNatr: 0.3 },
            { pivot: 30, maxAge: 720, touch: 1, zone: 0.4, back: 0.1, sl: 0.3, rr: 1.2, grid: 1, be: 0, tmr: 120, pause: 15, minNatr: 0.2 }),
        lvlBreak: P(
            { pivot: 120, maxAge: 720, touch: 2, brk: 0.5, sl: 0.6, rr: 2.5, volX: 2, grid: 3, be: 1, trail: 1.5, trailFrom: 3, tmr: 480, pause: 60, minNatr: 0.3 },
            { pivot: 60, maxAge: 720, touch: 1, brk: 0.3, sl: 0.5, rr: 2, volX: 1.5, grid: 2, be: 1, trail: 1.5, trailFrom: 2.5, tmr: 240, pause: 30, minNatr: 0.3 },
            { pivot: 30, maxAge: 720, touch: 1, brk: 0.2, sl: 0.4, rr: 1.5, volX: 0, grid: 1, be: 0, tmr: 120, pause: 15, minNatr: 0.2 }),
        trBounce: P(
            { pr: 30, maxAge: 720, zone: 0.2, back: 0.3, sl: 0.5, rr: 2, grid: 2, be: 1, tmr: 240, pause: 60, minNatr: 0.3 },
            { pr: 20, maxAge: 480, zone: 0.3, back: 0.2, sl: 0.4, rr: 1.5, grid: 2, be: 1, tmr: 180, pause: 30, minNatr: 0.3 },
            { pr: 10, maxAge: 240, zone: 0.4, back: 0.1, sl: 0.3, rr: 1.2, grid: 1, be: 0, tmr: 120, pause: 15, minNatr: 0.2 }),
        trBreak: P(
            { pr: 30, maxAge: 720, brk: 0.5, sl: 0.6, rr: 2.5, volX: 2, grid: 3, be: 1, trail: 1.5, trailFrom: 3, tmr: 480, pause: 60, minNatr: 0.3 },
            { pr: 20, maxAge: 480, brk: 0.3, sl: 0.5, rr: 2, volX: 1.5, grid: 2, be: 1, trail: 1.5, trailFrom: 2.5, tmr: 240, pause: 30, minNatr: 0.3 },
            { pr: 10, maxAge: 240, brk: 0.2, sl: 0.4, rr: 1.5, volX: 0, grid: 1, be: 0, tmr: 120, pause: 15, minNatr: 0.2 }),
        impFade: P(
            { win: 5, mv: 6, volX: 4, sl: 0.5, ret: 0.5, grid: 1, tmr: 30, pause: 60, minNatr: 0.3 },
            { win: 5, mv: 4, volX: 3, sl: 0.5, ret: 0.4, grid: 1, tmr: 20, pause: 30, minNatr: 0.3 },
            { win: 3, mv: 3, volX: 2, sl: 0.4, ret: 0.3, grid: 1, tmr: 15, pause: 15, minNatr: 0.2 }),
        impCont: P(
            { rise: 80, win: 15, mv: 4, volX: 3, slPct: 3, rr: 3, grid: 3, gridPct: 70, be: 1, trail: 2, trailFrom: 3, tmr: 720, pause: 240, minNatr: 0.3 },
            { rise: 40, win: 15, mv: 3, volX: 2, slPct: 4, rr: 2.5, grid: 3, gridPct: 70, be: 1, trail: 1.5, trailFrom: 2.5, tmr: 480, pause: 120, minNatr: 0.3 },
            { rise: 20, win: 10, mv: 2.5, volX: 1.5, slPct: 5, rr: 2, grid: 2, gridPct: 80, be: 1, trail: 1.5, trailFrom: 2, tmr: 240, pause: 60, minNatr: 0.2 }),
        dca: P(
            { side: 'long', so: 5, step: 2, stepX: 1.3, volX: 1.2, tp: 1.5, sl: 12, pause: 60 },
            { side: 'long', so: 6, step: 1.5, stepX: 1.2, volX: 1.4, tp: 1.2, sl: 20, pause: 30 },
            { side: 'long', so: 8, step: 1, stepX: 1.15, volX: 1.6, tp: 1, sl: 25, pause: 15 }),
    });
    const STOP_CAP = 5;          // % — стоп не далі від входу
    const FEES = { takerPct: 0.05, makerPct: 0.02, slipPct: 0.02 };
    const VOL_BASE = 60;         // хв — «звичайний» обсяг рахуємо за годину перед вікном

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
    // Межі: стоп — не далі STOP_CAP %; рівні й лінії вміщаються у вікно сервера (2000 свічок). Сітку, беззбиток і трейлінг задають «Свої виходи».
    const R = (min, max, step, int = false) => Object.freeze({ min, max, step, int });
    const LVL = { maxAge: R(60, 1000, 10, true), touch: R(1, 5, 1, true) }, TREND = { pr: R(5, 60, 1, true), maxAge: R(60, 1000, 10, true) };
    const PIVOT = { pivot: R(10, 240, 5, true), ...LVL }, REV = { zone: R(0.05, 2, 0.05), back: R(0, 2, 0.05) }, BRK = { brk: R(0, 3, 0.05), volX: R(0, 20, 0.1) };
    const TAIL = { sl: R(0.1, 5, 0.05), rr: R(0.3, 10, 0.1), tmr: R(5, 2880, 5, true), pause: R(1, 1440, 5, true) }, VOLA = { minNatr: R(0.05, 3, 0.05) };
    const DEN = { wallX: R(2, 20, 0.5) }, DEN_TAIL = { ...TAIL, sl: R(0.05, STOP_CAP, 0.05) };
    const PARAMS = Object.freeze({
        denBounce: { ...DEN, dist: R(0.1, 3, 0.1), ...DEN_TAIL },
        denBreak: { ...DEN, eat: R(30, 95, 5, true), ...DEN_TAIL },
        lvlBounce: { ...PIVOT, ...REV, ...VOLA, ...TAIL },
        lvlBreak: { ...PIVOT, ...BRK, ...VOLA, ...TAIL },
        trBounce: { ...TREND, ...REV, ...VOLA, ...TAIL },
        trBreak: { ...TREND, ...BRK, ...VOLA, ...TAIL },
        impFade: { win: R(2, 60, 1, true), mv: R(0.5, 20, 0.5), volX: R(0, 20, 0.1), ...VOLA, sl: TAIL.sl, ret: R(0.1, 1, 0.05), tmr: TAIL.tmr, pause: TAIL.pause },
        impCont: { rise: R(3, 200, 1), win: R(2, 60, 1, true), mv: R(0.5, 20, 0.5), volX: R(0, 20, 0.1), ...VOLA, slPct: R(0.3, STOP_CAP, 0.1), rr: TAIL.rr, tmr: TAIL.tmr, pause: TAIL.pause },
        dca: { so: R(1, 10, 1, true), step: R(0.2, 10, 0.1), stepX: R(1, 2, 0.05), volX: R(1, 2.5, 0.05), tp: R(0.3, 10, 0.1), sl: R(2, 50, 1), pause: TAIL.pause },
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
            grid: pr.grid || 1, gridPct: pr.gridPct || 100, gridLevels: false, shares: null,
            beAfter: pr.be || 0, beOff: 0.05, beMove: Infinity, stepStop: false,
            trailNatr: pr.trail || Infinity, trailFrom: pr.trail ? pr.trailFrom : Infinity, trailAfterTp: false,
            fakeNatr: Infinity, fakeMin: -1, obMin: Infinity, boxMin: Infinity,
            timerMin: pr.tmr || Infinity, optimistic: false,
        });
    }

    // Обсяг вікна [s..k] у скільки разів більший за звичайний (середній за VOL_BASE свічок до вікна)
    function volRatio(c, s, k) {
        if (s - VOL_BASE < 0) return 0;
        let w = 0, b = 0;
        for (let j = s; j <= k; j++) w += c.v[j];
        for (let j = s - VOL_BASE; j < s; j++) b += c.v[j];
        const base = b / VOL_BASE * (k - s + 1);
        return base > 0 ? w / base : 0;
    }
    const volOk = (c, k, pr, win = 1) => !(pr.volX > 0) || volRatio(c, k - win + 1, k) >= pr.volX;

    // ---------- Рівні (горизонтальні) ----------
    function levelState(pr) {
        return { levels: core().makeLevels({ pivot: pr.pivot, maxAge: pr.maxAge, merge: 0.3, zakol: Math.min(0.3, pr.brk || 0.3),
            levelTfs: [1], pivotTf: 10, minTouches: 1 }) };
    }
    const levelUpd = (c, i, st) => st.levels.update(c, i, st.natr[i]);

    function lvlBounce(c, k, st, pr) {
        const x = c.c[k], u = st.natr[k] / 100 * x;
        let best = null;
        for (const L of st.levels.list) {
            if (L.touches < pr.touch) continue;
            const d = L.p > x ? -1 : 1;                                     // опір над ціною → Short, підтримка під нею → Long
            const near = d < 0 ? c.h[k] >= L.p - pr.zone * u : c.l[k] <= L.p + pr.zone * u;
            const away = (x - L.p) * d >= pr.back * u;
            const fresh = d < 0 ? c.h[k - 1] < L.p - pr.zone * u : c.l[k - 1] > L.p + pr.zone * u;
            if (!near || !away || !fresh) continue;
            if (best && Math.abs(best.level - x) <= Math.abs(L.p - x)) continue;
            const stop = d < 0 ? Math.max(c.h[k], L.p) + pr.sl * u : Math.min(c.l[k], L.p) - pr.sl * u;
            best = { dir: d, stop, rr: pr.rr, level: L.p };
        }
        return best;
    }

    function lvlBreak(c, k, st, pr) {
        const x = c.c[k], px = c.c[k - 1], u = st.natr[k] / 100 * x;
        if (!volOk(c, k, pr)) return null;
        for (const L of st.levels.list) {
            if (L.touches < pr.touch) continue;
            if (px <= L.p && x >= L.p + pr.brk * u) return { dir: 1, stop: L.p - pr.sl * u, rr: pr.rr, level: L.p };
            if (px >= L.p && x <= L.p - pr.brk * u) return { dir: -1, stop: L.p + pr.sl * u, rr: pr.rr, level: L.p };
        }
        return null;
    }

    // ---------- Похилі лінії: через дві останні підтверджені вершини (спадні) або западини (висхідні) ----------
    const KEEP_PIVOTS = 6;
    function trendState() { return { ph: [], pl: [] }; }
    function trendUpd(c, i, st, pr) {
        const r = pr.pr, j = i - r;
        if (j < r) return;
        let hi = true, lo = true;
        for (let q = j - r; q <= i; q++) {
            if (q === j) continue;
            if (c.h[q] >= c.h[j]) hi = false;
            if (c.l[q] <= c.l[j]) lo = false;
            if (!hi && !lo) break;
        }
        if (hi) { st.ph.push({ i: j, p: c.h[j] }); if (st.ph.length > KEEP_PIVOTS) st.ph.shift(); }
        if (lo) { st.pl.push({ i: j, p: c.l[j] }); if (st.pl.length > KEEP_PIVOTS) st.pl.shift(); }
    }
    // Лінія на свічці k: { at(j) } або null. up = 1 — лінія опору по вершинах (спадна), −1 — підтримки по западинах (висхідна).
    // Лінія дійсна, якщо від другої точки до k−1 жодне закриття не вийшло за неї.
    function lineAt(c, k, st, pr, up) {
        const pts = up > 0 ? st.ph : st.pl;
        if (pts.length < 2) return null;
        const a = pts[pts.length - 2], b = pts[pts.length - 1];
        if ((b.p - a.p) * up >= 0 || k - a.i > pr.maxAge) return null;
        const s = (b.p - a.p) / (b.i - a.i), at = j => b.p + s * (j - b.i);
        for (let j = b.i + 1; j < k; j++) if ((c.c[j] - at(j)) * up > 0) return null;
        return { at };
    }

    function trBounce(c, k, st, pr) {
        const x = c.c[k], u = st.natr[k] / 100 * x;
        for (const up of [1, -1]) {
            const ln = lineAt(c, k, st, pr, up);
            if (!ln) continue;
            const v = ln.at(k), d = -up, ext = up > 0 ? c.h[k] : c.l[k], prevExt = up > 0 ? c.h[k - 1] : c.l[k - 1];
            const near = (ext - (v - up * pr.zone * u)) * up >= 0;
            const away = (v - x) * up >= pr.back * u;
            const fresh = (prevExt - (ln.at(k - 1) - up * pr.zone * u)) * up < 0;
            if (near && away && fresh) return { dir: d, stop: up > 0 ? Math.max(ext, v) + pr.sl * u : Math.min(ext, v) - pr.sl * u, rr: pr.rr, level: v };
        }
        return null;
    }

    function trBreak(c, k, st, pr) {
        const x = c.c[k], u = st.natr[k] / 100 * x;
        if (!volOk(c, k, pr)) return null;
        for (const up of [1, -1]) {
            const ln = lineAt(c, k, st, pr, up);
            if (!ln) continue;
            const v = ln.at(k);
            if ((c.c[k - 1] - ln.at(k - 1)) * up <= 0 && (x - v) * up >= pr.brk * u) return { dir: up, stop: v - up * pr.sl * u, rr: pr.rr, level: v };
        }
        return null;
    }

    // ---------- Імпульс ----------
    // Затухання: різкий рух за win хв на великому обсязі → вхід проти руху, стоп за крайньою ціною, тейк — частина відкату
    function impFade(c, k, st, pr) {
        const s = k - pr.win + 1;
        if (s < VOL_BASE) return null;
        const x = c.c[k], u = st.natr[k] / 100 * x, mv = x - c.o[s];
        if (Math.abs(mv) < pr.mv * u || volRatio(c, s, k) < pr.volX) return null;
        const d = mv > 0 ? -1 : 1;
        let ext = d < 0 ? -Infinity : Infinity;
        for (let j = s; j <= k; j++) ext = d < 0 ? Math.max(ext, c.h[j]) : Math.min(ext, c.l[j]);
        return { dir: d, stop: ext - d * pr.sl * u, tgt: x + d * pr.ret * Math.abs(mv), level: ext };
    }

    // Продовження: ціна вже пройшла rise % від мінімуму (максимуму) доби і ще прискорюється на обсязі → вхід за рухом
    const DAY = 1440;
    function impCont(c, k, st, pr) {
        const s = k - pr.win + 1;
        if (k < DAY || s < VOL_BASE) return null;
        let lo = Infinity, hi = -Infinity;
        for (let j = k - DAY + 1; j <= k; j++) { if (c.l[j] < lo) lo = c.l[j]; if (c.h[j] > hi) hi = c.h[j]; }
        const x = c.c[k], u = st.natr[k] / 100 * x, mv = x - c.o[s];
        const d = (x / lo - 1) * 100 >= pr.rise ? 1 : (1 - x / hi) * 100 >= pr.rise ? -1 : 0;
        if (!d || mv * d < pr.mv * u || volRatio(c, s, k) < pr.volX) return null;
        return { dir: d, stopPct: pr.slPct, rr: pr.rr, level: d > 0 ? lo : hi };
    }

    const SIG = {
        lvlBounce: { sig: lvlBounce, init: levelState, upd: levelUpd },
        lvlBreak: { sig: lvlBreak, init: levelState, upd: levelUpd },
        trBounce: { sig: trBounce, init: trendState, upd: trendUpd },
        trBreak: { sig: trBreak, init: trendState, upd: trendUpd },
        impFade: { sig: impFade },
        impCont: { sig: impCont },
    };

    // Сигнал + ціна входу → план угоди у формі BosCore (або null: стоп чи тейк уже позаду)
    // exits (normExits) — свої стоп, тейк і сітка замість профілю; tick — крок ціни (для відстаней у тіках)
    function plan(i, sg, entry, natr, pr, exits, tick) {
        if (!(entry > 0)) return null;
        const d = sg.dir, u = natr / 100 * entry;
        let stop = sg.stopPct ? entry * (1 - d * sg.stopPct / 100) : sg.stop;
        if (exits && exits.sl) stop = entry - d * distPx(exits.sl, entry, u, tick, 0);
        if (!((entry - stop) * d > 0)) return null;
        if (Math.abs(entry - stop) > STOP_CAP / 100 * entry) stop = entry - d * STOP_CAP / 100 * entry;
        const target = exits ? entry + d * distPx(exits.tp, entry, u, tick, Math.abs(entry - stop))
            : sg.tgt !== undefined ? sg.tgt : entry + d * sg.rr * Math.abs(entry - stop);
        if (!((target - entry) * d > 0)) return null;
        const n = exits ? exits.grid : pr.grid || 1, takes = [];
        for (let q = 1; q <= n; q++) takes.push(entry + (target - entry) * q / n);
        return { i, dir: d, entry, stop, target, takes, level: sg.level !== undefined ? sg.level : entry, cas: [], natr, u: natr / 100 * entry };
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
        if (id === 'impCont') {
            if (k < DAY) return { k: 'short' };
            let lo = Infinity, hi = -Infinity;
            for (let j = k - DAY + 1; j <= k; j++) { lo = Math.min(lo, c.l[j]); hi = Math.max(hi, c.h[j]); }
            const now = Math.max((x / lo - 1) * 100, (1 - x / hi) * 100);
            if (now < pr.rise) return { k: 'rise', now: r1(now), need: pr.rise };
        }
        const s = Math.max(0, k - pr.win + 1);
        return { k: 'move', now: r1(Math.abs(x - c.o[s]) / (natr / 100 * x)), need: pr.mv, win: pr.win };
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
    // Відступ k-го страхувального ордера від першого входу: step × (1 + stepX + … + stepX^(k−1)) %; обсяг — volX^k від першого.
    // Песимістично: у свічці, де добрано ордер, тейк від нової середньої перевіряється вже з наступної; стоп — раніше за тейк.
    // Результат угоди — у % від усього бюджету угоди (перший ордер + усі страхувальні).
    function dcaLadder(pr) {
        const out = [];
        let dev = 0, inc = pr.step;
        for (let k = 1; k <= pr.so; k++) { dev += inc; inc *= pr.stepX; out.push({ dev, v: Math.pow(pr.volX, k) }); }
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
