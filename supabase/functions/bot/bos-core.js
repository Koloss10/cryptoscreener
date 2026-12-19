// Стратегія «Злам структури»: каскад рівнів і вхід на підході до першого рівня, на його пробої, на ретесті або на реакції.
// Налаштування за замовчуванням — з конструктора, показаного в відео Diops (знімки власника 18.12.2026):
// рівні з 1 хв, 1 дотик, склейка 0,3 %, закол прощається до 0,5 NATR, перший рівень не далі 2 %, крок ≤ 8 NATR,
// у каскаді 2–4 рівні, ціль — верхній рівень; вхід на підході 0,3 NATR, не проти останньої свічки, не поруч
// з минулим входом, пауза 1 год після угоди; 6 тейків по сітці до цілі закривають 80 %, стоп за зоною ретесту
// + 0,2 NATR (запасний 4 %, не далі 5 %), беззбиток +0,05 % після 2-го тейка, трейлінг 1,5 NATR після ходу 3 NATR,
// аварійний вихід — повернення за рівень на 1,5 NATR у перші 10 хв.
// Усі додаткові можливості (етап 2, 19.12) за замовчуванням вимкнені: з DEFAULTS рушій торгує так само, як до них.
// NATR — ATR(14) п'ятихвилинних свічок у % ціни (як у скрінерах). Без DOM і мережі.
// Ведення угоди — по одній свічці (openTrade / tradeStep), щоб той самий код працював і на історії, і наживо.
// Тести: tests/bos-core.test.js. Перевірка на історії: tools/bos-backtest.mjs, результати — docs/BOS.md.
(function (root) {
    'use strict';

    const DEFAULTS = Object.freeze({
        side: 'both',          // 'long' | 'short' | 'both'
        pivot: 120,            // рівень — екстремум серед сусідів на pivot свічок у кожен бік (1 хв); 120 підібрано за
                               // кількістю угод і монет бота автора (153 угоди / 86 монет проти 196 / 86), не за прибутком
        maxAge: 720,           // рівні не старші за 12 год
        levelTfs: [1],         // таймфрейми рівнів, хв. Для старших ТФ — екстремум серед pivotTf свічок цього ТФ у кожен бік
        pivotTf: 10,           // наш власний вибір (у Diops число не назване): 10 свічок ТФ у кожен бік; вік — до 6 × 10 свічок ТФ
        minTouches: 1,         // рівень підтверджено стільки разів (кілька вершин на одній ціні)
        merge: 0.3,            // % — ближчі рівні рахуються одним
        zakol: 0.5,            // NATR — прокол рівня закриттям ближче цього прощається
        firstMax: 2,           // % — перший рівень не далі від ціни
        stepMax: 8,            // NATR — сусідні рівні каскаду не далі
        minLevels: 2, maxLevels: 4,
        targetN: 0,            // ціль: 0 — верхній рівень каскаду, N ≥ 2 — рівень №N (вхідний рівень — №1)
        targetOff: 0,          // NATR — тейк не доходячи до цільового рівня
        entry: 'approach',     // 'approach' — підхід на entryNatr до рівня, 'break' — пробій на entryNatr,
                               // 'retest' — пробій на entryNatr і повернення до рівня, 'reaction' — пробій, дотик і відштовхування
        entryNatr: 0.3,
        rtZone: 0.3, rtWait: 900,                 // ретест: повернення до рівня в межах ± rtZone NATR, чекаємо rtWait с
        reZone: 0.3, reN: 2, reMove: 0.5, reWin: 30, reAnd: false,   // реакція: дотик ≤ reZone, reN свічок від рівня
                               // або (reAnd — і) хід reMove NATR від дотику, усе — за reWin хв після пробою
        againstCandles: 1,     // не входимо проти останніх N закритих свічок (N > 1 — проти руху за N свічок у цілому)
        nearPrev: 1,           // NATR — не входимо поруч з минулим входом на цій монеті (у межах 24 год)
        consMin: 0, consW: 1.5,                   // перед входом ціна стояла consMin хв у діапазоні до consW NATR
        volX: 0, volWin: 20,                      // обсяг останньої закритої свічки в volX разів більший за середній за volWin хв
        accMin: 0, accN: 3,                       // не входимо, якщо за accMin хв ціна пройшла до рівня більше accN NATR
        pauseMin: 60,          // хв — пауза на монеті після угоди
        grid: 6, gridPct: 80,  // тейки по сітці до цілі, частка позиції
        gridSpan: 1,           // сітка до gridSpan × відстані до цілі (1 — рівно до цілі)
        gridLevels: false,     // true — тейки на рівнях каскаду від другого до цільового
        shares: null,          // свої частки ступенів сітки, % позиції (масив); null — порівну
        swingWin: 30,          // хв — зона ретесту: екстремум останніх свічок
        stopOff: 0.2,          // NATR — відступ стопа за зону ретесту (або за свічку пробою)
        stopReserve: 4,        // % — запасний стоп, якщо зони ретесту немає
        stopCap: 5,            // % — стеля стопа: далі не ставимо
        capSkip: false,        // true — стоп далі стелі: угоду пропускаємо, а не підтягуємо стоп
        beAfter: 2, beOff: 0.05,
        beMove: Infinity,      // NATR — беззбиток після ходу ціни на стільки (без тейка)
        stepStop: false,       // після кожної наступної ступені сітки стоп — на ціну попередньої
        boxMin: Infinity, boxW: 1, boxOff: 0.1,   // боковик boxMin хв у діапазоні boxW NATR — стоп за його край + boxOff NATR
        obMin: Infinity, obBack: 0.5,             // перешкода: дійшли до рівня каскаду попереду в плюсі ≥ obMin NATR
                                                  // і відкотились від нього на obBack NATR — виходимо
        trailNatr: 1.5, trailFrom: 3,
        fakeNatr: 1.5, fakeMin: 10,
        minNatr: 0.8, maxNatr: Infinity, minVol24: 5e6, maxVol24: Infinity,
        stopMode: 'retest',    // 'retest' — за зоною ретесту; 'entry' — на stopReserve % від входу; 'candle' — за свічкою пробою
        timerMin: Infinity,    // хв — закрити угоду за закриттям свічки через стільки хвилин
        trailAfterTp: false,   // трейлінг лише після першого тейка
        coinBlockN: 0, coinBlockMin: 60,   // після N стопів підряд на монеті — блок на coinBlockMin хв (0 — вимкнено)
        dayLimit: 0,           // не більше N входів у монету за 24 год (0 — без ліміту)
        sched: null,           // розклад входів: 168 позначок (тиждень з понеділка × 24 год UTC); null — цілодобово
        t0: 0,                 // хвилина Unix-часу, що відповідає t = 0 (на історії — 2026-01-01, наживо — 0)
        natrTf: 5,             // хв — таймфрейм ATR(14) для NATR
        takerPct: 0.05, makerPct: 0.02, slipPct: 0.02,
        optimistic: false,     // true — у свічці зі стопом і тейком спершу тейк (лише для перевірки чутливості)
    });
    const ARM_MAX = 60;        // хв — найдовше чекаємо обсяг на «зведеному» вході

    // NATR для кожної хвилинної свічки: ATR(period) за останніми закритими 5-хв свічками, % від закриття.
    // c — масиви { t (хв), h, l, c }. Свічка 5 хв закрита, коли закрилась її остання хвилина.
    function natrSeries(c, period = 14, tf = 5) {
        const n = c.t.length, out = new Float64Array(n);
        let bh = -Infinity, bl = Infinity, prevC = NaN, atr = NaN, cnt = 0, sum = 0, cur = null;
        for (let i = 0; i < n; i++) {
            const b = Math.floor(c.t[i] / tf);
            if (cur !== null && b !== cur) { bh = -Infinity; bl = Infinity; }
            cur = b;
            bh = Math.max(bh, c.h[i]); bl = Math.min(bl, c.l[i]);
            if ((c.t[i] + 1) % tf === 0) {           // остання хвилина 5-хв свічки
                const tr = isNaN(prevC) ? bh - bl : Math.max(bh - bl, Math.abs(bh - prevC), Math.abs(bl - prevC));
                if (cnt < period) { sum += tr; cnt++; if (cnt === period) atr = sum / period; }
                else atr = (atr * (period - 1) + tr) / period;
                prevC = c.c[i];
            }
            out[i] = isNaN(atr) ? NaN : atr / c.c[i] * 100;
        }
        return out;
    }

    // Рівні, що живуть: додаємо підтверджені екстремуми, зливаємо близькі, прибираємо пробиті й старі.
    // Рівні старших ТФ — лише із закритих свічок цього ТФ (свічка tf хв закрита з її останньою хвилиною).
    function makeLevels(opt) {
        const lv = [];
        const tfs = (opt.levelTfs || [1]).filter(tf => tf > 1).map(tf => ({ tf, h: [], l: [], at: [], cur: null, bh: -Infinity, bl: Infinity,
            age: Math.max(opt.maxAge, 6 * opt.pivotTf * tf) }));
        const one = !opt.levelTfs || opt.levelTfs.includes(1);
        return {
            list: lv,
            update(c, i, natr) {
                const r = opt.pivot, k = i - r;
                if (one && k >= r) {
                    let hi = true, lo = true;
                    for (let j = k - r; j <= i; j++) {
                        if (j === k) continue;
                        if (c.h[j] >= c.h[k]) hi = false;
                        if (c.l[j] <= c.l[k]) lo = false;
                        if (!hi && !lo) break;
                    }
                    if (hi) add(c.h[k], k, 1, opt.maxAge);
                    if (lo) add(c.l[k], k, -1, opt.maxAge);
                }
                for (const T of tfs) tfBar(T, c, i);
                const tol = isNaN(natr) ? 0 : opt.zakol * natr / 100;
                for (let j = lv.length - 1; j >= 0; j--) {
                    const L = lv[j], x = c.c[i];
                    const broken = L.up > 0 ? x > L.p * (1 + tol) : x < L.p * (1 - tol);
                    if (broken || i - L.i > L.age) lv.splice(j, 1);
                }
            },
        };
        function tfBar(T, c, i) {
            const b = Math.floor(c.t[i] / T.tf);
            if (T.cur !== null && b !== T.cur) { T.bh = -Infinity; T.bl = Infinity; }
            T.cur = b;
            T.bh = Math.max(T.bh, c.h[i]); T.bl = Math.min(T.bl, c.l[i]);
            if ((c.t[i] + 1) % T.tf !== 0) return;
            T.h.push(T.bh); T.l.push(T.bl); T.at.push(i);
            const r = opt.pivotTf, last = T.h.length - 1, k = last - r;
            if (k < r) return;
            let hi = true, lo = true;
            for (let j = k - r; j <= last; j++) {
                if (j === k) continue;
                if (T.h[j] >= T.h[k]) hi = false;
                if (T.l[j] <= T.l[k]) lo = false;
                if (!hi && !lo) break;
            }
            if (hi) add(T.h[k], T.at[k], 1, T.age);
            if (lo) add(T.l[k], T.at[k], -1, T.age);
        }
        function add(p, i, up, age) {
            const near = lv.find(L => Math.abs(L.p - p) / L.p * 100 <= opt.merge);
            if (near) { near.touches++; near.i = Math.max(near.i, i); near.age = Math.max(near.age, age); return; }
            lv.push({ p, i, up, touches: 1, age });
        }
    }

    // Каскад у бік угоди: dir 1 — рівні над ціною (Long), −1 — під ціною (Short). Повертає ціни рівнів від найближчого.
    function cascade(levels, price, natr, dir, opt) {
        const minT = opt.minTouches || 1;
        const side = levels.filter(L => !(L.touches < minT)).map(L => L.p).filter(p => dir > 0 ? p > price : p < price)
            .sort((a, b) => dir > 0 ? a - b : b - a);
        if (!side.length || Math.abs(side[0] - price) / price * 100 > opt.firstMax) return null;
        const out = [side[0]], step = opt.stepMax * natr / 100 * price;
        for (let j = 1; j < side.length && out.length < opt.maxLevels; j++) {
            if (Math.abs(side[j] - out[out.length - 1]) > step) break;
            out.push(side[j]);
        }
        return out.length >= opt.minLevels ? out : null;
    }

    // Розклад: позначка години тижня (0 — понеділок 00:00 UTC) для хвилини t
    function weekHour(t, t0 = 0) {
        const m = t + t0, day = Math.floor(m / 1440);
        return ((day + 3) % 7 + 7) % 7 * 24 + Math.floor((m - day * 1440) / 60);   // 1970-01-01 — четвер
    }
    const schedOk = (t, opt) => !opt.sched || !!opt.sched[weekHour(t, opt.t0)];

    // Чи входимо на свічці i (за станом після закриття i−1). Повертає план угоди або null.
    // Ретест, реакція й вхід, що чекає обсягу, спершу «зводять» сетап (st.setup), а входять на наступних свічках.
    function signal(c, i, st, opt) {
        const P = c.c[i - 1], natr = st.natr[i - 1];
        if (c.t[i] < st.pauseUntil || dayFull(st, c.t[i], opt) || !schedOk(c.t[i], opt)) return null;
        if (st.setup) return setupEntry(c, i, st, opt);
        if (!(natr >= opt.minNatr) || natr > opt.maxNatr || st.vol24 < opt.minVol24 || st.vol24 > opt.maxVol24) return null;
        for (const dir of [1, -1]) {
            if ((opt.side === 'long' && dir < 0) || (opt.side === 'short' && dir > 0)) continue;
            const cas = cascade(st.levels.list, P, natr, dir, opt);
            if (!cas) continue;
            const off = opt.entryNatr * natr / 100 * cas[0];
            const trig = opt.entry === 'approach' ? cas[0] - dir * off : cas[0] + dir * off;
            if ((trig - P) * dir <= 0) continue;                       // уже в зоні — чекаємо нового підходу
            if (!((dir > 0 ? c.h[i] : -c.l[i]) >= dir * trig)) continue;
            if (!candlesOk(c, i, dir, opt.againstCandles)) continue;
            if (st.lastEntry && c.t[i] - st.lastEntry.t < 1440 &&
                Math.abs(trig - st.lastEntry.p) < opt.nearPrev * natr / 100 * trig) continue;
            if (!preOk(c, i, dir, natr, P, opt)) continue;
            if (opt.entry === 'retest' || opt.entry === 'reaction') {
                st.setup = { mode: opt.entry, dir, cas, natr, t: c.t[i], brkI: i, ext: NaN };
                return null;
            }
            const ext = dir > 0 ? Math.min(c.l[i - 1], c.o[i]) : Math.max(c.h[i - 1], c.o[i]);
            if (!volOk(c, i, opt)) { st.setup = { mode: 'vol', dir, cas, natr, t: c.t[i], trig, off, ext }; return null; }
            return plan(c, i, dir, trig, cas, natr, opt, ext);
        }
        return null;
    }

    // Вхід зі зведеного сетапу на свічці i: ретест — лімітом біля рівня, реакція — ринком на відкритті,
    // «чекаємо обсяг» — як звичайний вхід за ціною спрацювання, або ринком, якщо ціна вже за нею.
    function setupEntry(c, i, st, opt) {
        const s = st.setup, d = s.dir, level = s.cas[0], u = s.natr / 100 * level, age = c.t[i] - s.t;
        const drop = () => { st.setup = null; return null; };
        if (s.mode === 'vol') {
            if (age > ARM_MAX || (c.c[i - 1] - s.trig) * d < -s.off) return drop();
            if (!volOk(c, i, opt)) return null;
            const entry = (c.o[i] - s.trig) * d >= 0 ? c.o[i] : (d > 0 ? c.h[i] : -c.l[i]) >= d * s.trig ? s.trig : NaN;
            if (isNaN(entry)) return null;
            st.setup = null;
            return plan(c, i, d, entry, s.cas, s.natr, opt, s.ext) || null;
        }
        if (s.mode === 'retest') {
            if (age > opt.rtWait / 60) return drop();
            if (!s.out) return null;                                       // ціна ще не відійшла за зону — це не повернення
            const x = level + d * opt.rtZone * u, deep = level - d * opt.rtZone * u;
            let entry = NaN;
            if ((c.o[i] - x) * d <= 0) { if ((c.o[i] - deep) * d < 0) return drop(); entry = c.o[i]; }
            else if (((d > 0 ? c.l[i] : c.h[i]) - x) * d <= 0) entry = x;
            if (isNaN(entry) || !volOk(c, i, opt)) return null;
            st.setup = null;
            return plan(c, i, d, entry, s.cas, s.natr, opt, s.ext) || null;
        }
        if (age > opt.reWin) return drop();                                // реакція
        if (!s.ready || !volOk(c, i, opt)) return null;
        st.setup = null;
        return plan(c, i, d, c.o[i], s.cas, s.natr, opt, s.ext) || null;
    }

    // Після закриття свічки k (поки угоди немає): свічка пробою для стопа «за свічкою», дотик і реакція від рівня.
    // Наше прочитання «пішла за рівень, потім повернулась»: повернення чи дотик рахуються лише після того, як свічка
    // закрилась за межею зони (інакше зона, ширша за пробій, «повертається» вже на наступній свічці).
    function setupStep(st, c, k, opt) {
        const s = st.setup;
        if (!s || s.mode === 'vol' || k < s.brkI) return;
        const d = s.dir, level = s.cas[0], u = s.natr / 100 * level;
        const zone = s.mode === 'retest' ? opt.rtZone : opt.reZone;
        if (k === s.brkI) s.ext = d > 0 ? c.l[k] : c.h[k];
        if (!s.out) { if ((c.c[k] - (level + d * zone * u)) * d > 0) s.out = true; return; }
        if (s.mode !== 'reaction') return;
        if ((c.c[k] - level) * d < -opt.reZone * u) { st.setup = null; return; }   // закрились глибоко за рівнем — реакції немає
        const far = d > 0 ? c.l[k] : c.h[k];
        if (!s.touched) {
            if ((far - (level + d * opt.reZone * u)) * d <= 0) { s.touched = true; s.low = far; s.cnt = 0; }
            return;
        }
        if ((far - s.low) * d < 0) s.low = far;
        s.cnt = (c.c[k] - c.o[k]) * d > 0 ? s.cnt + 1 : 0;
        const byCandles = opt.reN > 0 && s.cnt >= opt.reN, byMove = (c.c[k] - s.low) * d >= opt.reMove * u;
        if (opt.reAnd ? byCandles && byMove : byCandles || byMove) s.ready = true;
    }

    // N ≤ 1 — остання закрита свічка не проти угоди; N > 1 — за останні N свічок ціна не пішла проти угоди
    function candlesOk(c, i, dir, n) {
        if (n <= 0) return true;
        if (n === 1) return (c.c[i - 1] - c.o[i - 1]) * dir >= 0;
        if (i - n < 0) return false;
        return (c.c[i - 1] - c.o[i - n]) * dir >= 0;
    }

    // Проторговка перед пробоєм і розгін на підході (за закритими свічками до i−1)
    function preOk(c, i, dir, natr, P, opt) {
        const u = natr / 100 * P;
        if (opt.consMin > 0) {
            if (i - opt.consMin < 0) return false;
            let hi = -Infinity, lo = Infinity;
            for (let k = i - opt.consMin; k < i; k++) { hi = Math.max(hi, c.h[k]); lo = Math.min(lo, c.l[k]); }
            if (hi - lo > opt.consW * u) return false;
        }
        if (opt.accMin > 0) {
            if (i - opt.accMin < 0) return false;
            if ((P - c.o[i - opt.accMin]) * dir > opt.accN * u) return false;
        }
        return true;
    }

    // Обсяг останньої закритої свічки (i−1) у volX разів більший за середній за volWin свічок до неї
    function volOk(c, i, opt) {
        if (!(opt.volX > 0)) return true;
        const w = opt.volWin;
        if (i - 1 - w < 0) return false;
        let s = 0;
        for (let k = i - 1 - w; k < i - 1; k++) s += c.v[k];
        return c.v[i - 1] >= opt.volX * s / w;
    }

    function plan(c, i, dir, entry, cas, natr, opt, ext = NaN) {
        const u = natr / 100 * entry;
        let stop = NaN;
        if (opt.stopMode === 'retest') {
            let swing = dir > 0 ? Infinity : -Infinity;
            for (let k = Math.max(0, i - opt.swingWin); k < i; k++) swing = dir > 0 ? Math.min(swing, c.l[k]) : Math.max(swing, c.h[k]);
            stop = swing - dir * opt.stopOff * u;
        } else if (opt.stopMode === 'candle') stop = ext - dir * opt.stopOff * u;
        if (!isFinite(stop) || (entry - stop) * dir <= 0) stop = entry - dir * opt.stopReserve / 100 * entry;
        if (Math.abs(entry - stop) > opt.stopCap / 100 * entry) {
            if (opt.capSkip) return null;
            stop = entry - dir * opt.stopCap / 100 * entry;
        }
        const ti = opt.targetN >= 2 ? Math.min(opt.targetN, cas.length) - 1 : cas.length - 1;
        const target = cas[ti] - dir * opt.targetOff * u;
        if ((target - entry) * dir <= 0) return null;
        let takes = [];
        if (opt.gridLevels && opt.grid > 1) {
            takes = cas.slice(1, ti).filter(p => (p - entry) * dir > 0).slice(-(opt.grid - 1));
            takes.push(target);
        } else for (let k = 1; k <= opt.grid; k++) takes.push(entry + (target - entry) * opt.gridSpan * k / opt.grid);
        return { i, dir, entry, stop, target, takes, level: cas[0], cas, natr, u };
    }

    // Частки тейків: свої (якщо їх стільки ж, скільки тейків) або порівну в межах gridPct
    function shareList(p, opt) {
        const n = p.takes.length, own = Array.isArray(opt.shares) ? opt.shares : null;
        if (own && own.length === n) return own.map(x => x / 100);
        const total = own && own.length ? Math.min(100, own.reduce((a, b) => a + b, 0)) : opt.gridPct;
        return p.takes.map(() => total / 100 / n);
    }

    // Відкрита угода: стан, який ведеться по одній свічці (tradeStep) і наприкінці дає результат (closeTrade)
    function openTrade(p, opt) {
        const ahead = (p.cas || []).filter(L => (L - p.entry) * p.dir > 0 && (p.target - L) * p.dir > 0);
        return { p, shares: shareList(p, opt), left: 1, pnl: 0, fills: 0, stop: p.stop, kind: 'stop', best: p.entry,
            reason: 'end', exitI: -1, done: false, ahead, ob: null };
    }

    // Одна свічка j відкритої угоди. Песимістично: якщо в одній свічці і стоп, і тейк — спершу стоп.
    // На свічці входу стоп і тейки — лише за закриттям. Повертає true, коли угоду закрито.
    function tradeStep(ts, c, j, opt) {
        const p = ts.p, d = p.dir, first = j === p.i;
        const lo = first ? c.c[j] : (d > 0 ? c.l[j] : c.h[j]);
        const hi = first ? c.c[j] : (d > 0 ? c.h[j] : c.l[j]);
        const stopNow = ts.stop;                                // стоп, що стояв на початку свічки
        const close = (reason, px, fee) => { if (px !== undefined) exitAt(ts, px, ts.left, fee); ts.reason = reason; ts.exitI = j; ts.done = true; return true; };
        if (opt.optimistic) fill(ts, hi, opt);                  // перевірка чутливості: спершу тейки
        if (ts.left <= 1e-9) return close('takes');
        if ((lo - stopNow) * d <= 0) return close(ts.kind, taker(first ? c.c[j] : stopNow, d, opt), opt.takerPct);
        const age = c.t[j] - c.t[p.i];
        if (!first && age <= opt.fakeMin && (p.level - c.c[j]) * d >= opt.fakeNatr * p.u) return close('fake', taker(c.c[j], d, opt), opt.takerPct);
        fill(ts, hi, opt);
        if (ts.left <= 1e-9) return close('takes');
        if (age >= opt.timerMin) return close('timer', taker(c.c[j], d, opt), opt.takerPct);
        ts.best = d > 0 ? Math.max(ts.best, hi) : Math.min(ts.best, hi);
        if (!first && obstacle(ts, c, j, hi, opt)) return close('obstacle', taker(c.c[j], d, opt), opt.takerPct);
        const moved = (ts.best - p.entry) * d;
        if (moved >= opt.beMove * p.u) moveStop(ts, p.entry * (1 + d * opt.beOff / 100), 'be');
        if (moved >= opt.trailFrom * p.u && (!opt.trailAfterTp || ts.fills > 0)) moveStop(ts, ts.best - d * opt.trailNatr * p.u, 'trail');
        if (age >= opt.boxMin) boxStop(ts, c, j, opt);
        return false;
    }

    // Перешкода: ціна дійшла до рівня каскаду попереду (у плюсі ≥ obMin NATR) і відкотилась від нього на obBack NATR
    function obstacle(ts, c, j, hi, opt) {
        if (!isFinite(opt.obMin) || !ts.ahead.length) return false;
        const p = ts.p, d = p.dir, z = 0.1 * p.u;
        for (const L of ts.ahead) if ((hi - (L - d * z)) * d >= 0 && (L - p.entry) * d >= opt.obMin * p.u && (ts.ob === null || (L - ts.ob) * d > 0)) ts.ob = L;
        return ts.ob !== null && (ts.ob - c.c[j]) * d >= opt.obBack * p.u;
    }

    // Боковик boxMin хв у діапазоні boxW NATR — стоп за його край з відступом (лише ближче до ціни)
    function boxStop(ts, c, j, opt) {
        const p = ts.p, from = j - opt.boxMin + 1;
        if (from < p.i) return;
        let hi = -Infinity, lo = Infinity;
        for (let k = from; k <= j; k++) { hi = Math.max(hi, c.h[k]); lo = Math.min(lo, c.l[k]); }
        if (hi - lo > opt.boxW * p.u) return;
        moveStop(ts, p.dir > 0 ? lo - opt.boxOff * p.u : hi + opt.boxOff * p.u, 'box');
    }

    const taker = (px, d, opt) => px * (1 - d * opt.slipPct / 100);
    function exitAt(ts, px, frac, fee) { ts.pnl += frac * ((px - ts.p.entry) * ts.p.dir / ts.p.entry * 100 - fee); ts.left -= frac; }
    function moveStop(ts, to, kind) { if ((to - ts.stop) * ts.p.dir > 0) { ts.stop = to; ts.kind = kind; } }

    function fill(ts, hi, opt) {
        const p = ts.p, d = p.dir;
        while (ts.fills < p.takes.length && (hi - p.takes[ts.fills]) * d >= 0) {
            exitAt(ts, p.takes[ts.fills], ts.shares[ts.fills], opt.makerPct); ts.fills++;
            if (ts.fills === opt.beAfter) moveStop(ts, p.entry * (1 + d * opt.beOff / 100), 'be');
            if (opt.stepStop && ts.fills >= 2) moveStop(ts, p.takes[ts.fills - 2], 'step');
        }
    }

    // Результат угоди; якщо її не закрито (кінець історії) — за закриттям останньої свічки
    function closeTrade(ts, c, opt) {
        if (!ts.done) { ts.exitI = c.t.length - 1; ts.reason = 'end'; }
        if (ts.left > 1e-9 && ts.reason === 'end') exitAt(ts, c.c[ts.exitI], ts.left, opt.takerPct);
        return { ret: ts.pnl - opt.takerPct, fills: ts.fills, reason: ts.reason, exitI: ts.exitI,
            riskPct: Math.abs(ts.p.entry - ts.p.stop) / ts.p.entry * 100 };
    }

    // Ведення угоди з свічки входу до виходу (на історії). Повертає результат у % від суми угоди (з комісіями).
    function manage(c, p, userOpt) {
        const opt = Object.assign({}, DEFAULTS, userOpt);
        const ts = openTrade(p, opt);
        for (let j = p.i; j < c.t.length; j++) if (tradeStep(ts, c, j, opt)) break;
        return closeTrade(ts, c, opt);
    }

    // Усі угоди однієї монети за історією: одна позиція за раз, пауза після угоди.
    // c — { t, o, h, l, c, v } (типізовані масиви, t — хвилини, v — обсяг у $). from/to — межі входів (хв).
    function runSymbol(c, userOpt = {}, from = -Infinity, to = Infinity) {
        const opt = Object.assign({}, DEFAULTS, userOpt);
        const n = c.t.length, trades = [];
        const st = { natr: natrSeries(c, 14, opt.natrTf), levels: makeLevels(opt), vol24: 0, pauseUntil: -Infinity, lastEntry: null,
            lossRow: 0, entries: [], setup: null };
        let vi = 0, ts = null;
        for (let i = 0; i < n; i++) {
            if (!ts && i > 0 && c.t[i] >= from && c.t[i] < to) {
                const p = signal(c, i, st, opt);
                if (p) { ts = openTrade(p, opt); st.setup = null; st.lastEntry = { t: c.t[i], p: p.entry }; }
            } else if (!ts && st.setup && !(c.t[i] >= from && c.t[i] < to)) st.setup = null;
            if (ts) { if (tradeStep(ts, c, i, opt)) finish(); }
            else setupStep(st, c, i, opt);
            st.vol24 += c.v[i];
            while (c.t[vi] <= c.t[i] - 1440) st.vol24 -= c.v[vi++];
            st.levels.update(c, i, st.natr[i]);
        }
        if (ts) finish();
        return trades;

        function finish() {
            const p = ts.p, r = closeTrade(ts, c, opt);
            trades.push({ t: c.t[p.i], tx: c.t[r.exitI], dir: p.dir, entry: p.entry, stop: p.stop, target: p.target,
                natr: p.natr, levels: p.cas.length, ...r });
            afterTrade(st, trades[trades.length - 1], opt);
            ts = null;
        }
    }

    // Наживо (серверний бот): чи є вхід на останній закритій свічці c (n−1). c — лише закриті свічки.
    // Рівні будуються за свічками до n−2, як на історії. Стан монети (пауза, минулий вхід, входи за добу, серія стопів) —
    // з угод бота ctx.trades [{ t, tx, ret, p }] (tx немає — угода ще відкрита), а не з прогону вікна: на ньому могли бути
    // угоди, яких бот не відкривав. ctx.vol24 — обіг за 24 год з тікера біржі (вікно свічок коротше за добу).
    // Ретест, реакція й очікування обсягу між запусками не зберігаються — сервер їх не вмикає (сигнал тут — null).
    function liveSignal(c, userOpt = {}, ctx = {}) {
        const opt = Object.assign({}, DEFAULTS, userOpt), n = c.t.length;
        if (n < 3) return null;
        const st = { natr: natrSeries(c, 14, opt.natrTf), levels: makeLevels(opt), vol24: +ctx.vol24 || 0, pauseUntil: -Infinity,
            lastEntry: null, lossRow: 0, entries: [], setup: null };
        for (const tr of (ctx.trades || []).slice().sort((a, b) => a.t - b.t)) {
            st.lastEntry = { t: tr.t, p: tr.p };
            if (tr.tx === undefined || tr.tx === null) st.pauseUntil = Infinity;
            else afterTrade(st, tr, opt);
        }
        for (let i = 0; i < n - 1; i++) st.levels.update(c, i, st.natr[i]);
        return signal(c, n - 1, st, opt);
    }

    // Стан монети після угоди: пауза, серія стопів підряд (блок монети), входи за останню добу.
    function afterTrade(st, tr, opt) {
        st.pauseUntil = tr.tx + opt.pauseMin;
        st.entries.push(tr.t);
        st.lossRow = tr.ret < 0 ? st.lossRow + 1 : 0;
        if (opt.coinBlockN > 0 && st.lossRow >= opt.coinBlockN) {
            st.pauseUntil = Math.max(st.pauseUntil, tr.tx + opt.coinBlockMin);
            st.lossRow = 0;
        }
    }

    // Чи вичерпано ліміт входів у монету за останні 24 год
    function dayFull(st, t, opt) {
        if (!(opt.dayLimit > 0)) return false;
        while (st.entries.length && st.entries[0] <= t - 1440) st.entries.shift();
        return st.entries.length >= opt.dayLimit;
    }

    // Портфель: не більше maxOpen угод одночасно; після lossN стопів у мінус за lossWin хв — пауза входів lossPause хв.
    function portfolio(trades, o = {}) {
        const maxOpen = o.maxOpen || 2, lossN = o.lossN || 3, lossWin = o.lossWin || 1440, lossPause = o.lossPause || 60;
        const sorted = trades.slice().sort((a, b) => a.t - b.t || a.sym?.localeCompare?.(b.sym) || 0);
        const open = [], losses = [], taken = [];
        let pausedUntil = -Infinity;
        for (const tr of sorted) {
            for (let k = open.length - 1; k >= 0; k--) if (open[k].tx < tr.t) {
                const x = open.splice(k, 1)[0];
                if (x.ret < 0) { losses.push(x.tx); while (losses.length && losses[0] < x.tx - lossWin) losses.shift(); if (losses.length >= lossN) { pausedUntil = x.tx + lossPause; losses.length = 0; } }
            }
            if (tr.t < pausedUntil || open.length >= maxOpen || open.some(x => x.sym && x.sym === tr.sym)) continue;
            open.push(tr); taken.push(tr);
        }
        return taken;
    }

    // Підсумки: кількість, частка прибуткових, profit factor, сума %, просідання суми угоди фіксованого розміру.
    // cmpPct — як у автора: кожна угода на 150 % поточного балансу, прибуток реінвестується (по черзі закриття).
    function stats(trades, stake = 200, deposit = 1000) {
        let eq = deposit, peak = deposit, dd = 0, win = 0, gp = 0, gl = 0, cmp = 1;
        for (const t of trades.slice().sort((a, b) => a.tx - b.tx)) {
            const x = stake * t.ret / 100;
            eq += x; peak = Math.max(peak, eq); dd = Math.max(dd, (peak - eq) / peak * 100);
            cmp *= Math.max(0, 1 + 1.5 * t.ret / 100);
            if (t.ret > 0) { win++; gp += t.ret; } else gl -= t.ret;
        }
        const n = trades.length;
        return { n, winPct: n ? win / n * 100 : 0, pf: gl ? gp / gl : (gp ? Infinity : 0), sumPct: gp - gl,
            avgPct: n ? (gp - gl) / n : 0, pnlUsd: eq - deposit, retPct: (eq - deposit) / deposit * 100, ddPct: dd,
            cmpPct: (cmp - 1) * 100 };
    }

    const api = { DEFAULTS, natrSeries, makeLevels, cascade, signal, setupStep, manage, openTrade, tradeStep, closeTrade,
        runSymbol, liveSignal, afterTrade, dayFull, portfolio, stats, weekHour };
    if (typeof module !== 'undefined' && module.exports) module.exports = api;
    else root.BosCore = api;
})(typeof window !== 'undefined' ? window : globalThis);
