// Стратегія «Злам структури»: каскад рівнів і вхід на підході до першого рівня або на його пробої.
// Налаштування за замовчуванням — з конструктора, показаного в відео Diops (знімки власника 18.12.2026):
// рівні з 1 хв, 1 дотик, склейка 0,3 %, закол прощається до 0,5 NATR, перший рівень не далі 2 %, крок ≤ 8 NATR,
// у каскаді 2–4 рівні, ціль — верхній рівень; вхід на підході 0,3 NATR, не проти останньої свічки, не поруч
// з минулим входом, пауза 1 год після угоди; 6 тейків по сітці до цілі закривають 80 %, стоп за зоною ретесту
// + 0,2 NATR (запасний 4 %, не далі 5 %), беззбиток +0,05 % після 2-го тейка, трейлінг 1,5 NATR після ходу 3 NATR,
// аварійний вихід — повернення за рівень на 1,5 NATR у перші 10 хв.
// NATR — ATR(14) п'ятихвилинних свічок у % ціни (як у скрінерах). Без DOM і мережі.
// Тести: tests/bos-core.test.js. Перевірка на історії: tools/bos-backtest.mjs, результати — docs/BOS.md.
(function (root) {
    'use strict';

    const DEFAULTS = Object.freeze({
        side: 'both',          // 'long' | 'short' | 'both'
        pivot: 120,            // рівень — екстремум серед сусідів на pivot свічок у кожен бік (1 хв); 120 підібрано за
                               // кількістю угод і монет бота автора (153 угоди / 86 монет проти 196 / 86), не за прибутком
        maxAge: 720,           // рівні не старші за 12 год
        merge: 0.3,            // % — ближчі рівні рахуються одним
        zakol: 0.5,            // NATR — прокол рівня закриттям ближче цього прощається
        firstMax: 2,           // % — перший рівень не далі від ціни
        stepMax: 8,            // NATR — сусідні рівні каскаду не далі
        minLevels: 2, maxLevels: 4,
        targetOff: 0,          // NATR — тейк не доходячи до верхнього рівня
        entry: 'approach',     // 'approach' — підхід на entryNatr до рівня, 'break' — пробій на entryNatr
        entryNatr: 0.3,
        againstCandles: 1,     // не входимо проти останніх N закритих свічок
        nearPrev: 1,           // NATR — не входимо поруч з минулим входом на цій монеті (у межах 24 год)
        pauseMin: 60,          // хв — пауза на монеті після угоди
        grid: 6, gridPct: 80,  // тейки по сітці до цілі, частка позиції
        gridSpan: 1,           // сітка до gridSpan × відстані до цілі (1 — рівно до цілі)
        swingWin: 30,          // хв — зона ретесту: екстремум останніх свічок
        stopOff: 0.2,          // NATR — відступ стопа за зону ретесту
        stopReserve: 4,        // % — запасний стоп, якщо зони ретесту немає
        stopCap: 5,            // % — стеля стопа: далі не ставимо
        beAfter: 2, beOff: 0.05,
        trailNatr: 1.5, trailFrom: 3,
        fakeNatr: 1.5, fakeMin: 10,
        minNatr: 0.8, maxNatr: Infinity, minVol24: 5e6, maxVol24: Infinity,
        stopMode: 'retest',    // 'retest' — за зоною ретесту; 'entry' — на stopReserve % від входу
        timerMin: Infinity,    // хв — закрити угоду за закриттям свічки через стільки хвилин
        trailAfterTp: false,   // трейлінг лише після першого тейка
        coinBlockN: 0, coinBlockMin: 60,   // після N стопів підряд на монеті — блок на coinBlockMin хв (0 — вимкнено)
        dayLimit: 0,           // не більше N входів у монету за 24 год (0 — без ліміту)
        natrTf: 5,             // хв — таймфрейм ATR(14) для NATR
        takerPct: 0.05, makerPct: 0.02, slipPct: 0.02,
        optimistic: false,     // true — у свічці зі стопом і тейком спершу тейк (лише для перевірки чутливості)
    });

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
    function makeLevels(opt) {
        const lv = [];
        return {
            list: lv,
            update(c, i, natr) {
                const r = opt.pivot, k = i - r;
                if (k >= r) {
                    let hi = true, lo = true;
                    for (let j = k - r; j <= i; j++) {
                        if (j === k) continue;
                        if (c.h[j] >= c.h[k]) hi = false;
                        if (c.l[j] <= c.l[k]) lo = false;
                        if (!hi && !lo) break;
                    }
                    if (hi) add(c.h[k], k, 1);
                    if (lo) add(c.l[k], k, -1);
                }
                const tol = isNaN(natr) ? 0 : opt.zakol * natr / 100;
                for (let j = lv.length - 1; j >= 0; j--) {
                    const L = lv[j], x = c.c[i];
                    const broken = L.up > 0 ? x > L.p * (1 + tol) : x < L.p * (1 - tol);
                    if (broken || i - L.i > opt.maxAge) lv.splice(j, 1);
                }
            },
        };
        function add(p, i, up) {
            const near = lv.find(L => Math.abs(L.p - p) / L.p * 100 <= opt.merge);
            if (near) { near.touches++; near.i = i; return; }
            lv.push({ p, i, up, touches: 1 });
        }
    }

    // Каскад у бік угоди: dir 1 — рівні над ціною (Long), −1 — під ціною (Short). Повертає ціни рівнів від найближчого.
    function cascade(levels, price, natr, dir, opt) {
        const side = levels.map(L => L.p).filter(p => dir > 0 ? p > price : p < price)
            .sort((a, b) => dir > 0 ? a - b : b - a);
        if (!side.length || Math.abs(side[0] - price) / price * 100 > opt.firstMax) return null;
        const out = [side[0]], step = opt.stepMax * natr / 100 * price;
        for (let j = 1; j < side.length && out.length < opt.maxLevels; j++) {
            if (Math.abs(side[j] - out[out.length - 1]) > step) break;
            out.push(side[j]);
        }
        return out.length >= opt.minLevels ? out : null;
    }

    // Чи входимо на свічці i (за станом після закриття i−1). Повертає план угоди або null.
    function signal(c, i, st, opt) {
        const P = c.c[i - 1], natr = st.natr[i - 1];
        if (!(natr >= opt.minNatr) || natr > opt.maxNatr || st.vol24 < opt.minVol24 || st.vol24 > opt.maxVol24 ||
            c.t[i] < st.pauseUntil || dayFull(st, c.t[i], opt)) return null;
        for (const dir of [1, -1]) {
            if ((opt.side === 'long' && dir < 0) || (opt.side === 'short' && dir > 0)) continue;
            const cas = cascade(st.levels.list, P, natr, dir, opt);
            if (!cas) continue;
            const off = opt.entryNatr * natr / 100 * cas[0];
            const trig = opt.entry === 'break' ? cas[0] + dir * off : cas[0] - dir * off;
            if ((trig - P) * dir <= 0) continue;                       // уже в зоні — чекаємо нового підходу
            if (!((dir > 0 ? c.h[i] : -c.l[i]) >= dir * trig)) continue;
            if (!candlesOk(c, i, dir, opt.againstCandles)) continue;
            if (st.lastEntry && c.t[i] - st.lastEntry.t < 1440 &&
                Math.abs(trig - st.lastEntry.p) < opt.nearPrev * natr / 100 * trig) continue;
            return plan(c, i, dir, trig, cas, natr, opt);
        }
        return null;
    }

    function candlesOk(c, i, dir, n) {
        for (let k = 1; k <= n; k++) if ((c.c[i - k] - c.o[i - k]) * dir < 0) return false;
        return true;
    }

    function plan(c, i, dir, entry, cas, natr, opt) {
        const u = natr / 100 * entry;
        let swing = dir > 0 ? Infinity : -Infinity;
        for (let k = Math.max(0, i - opt.swingWin); k < i; k++) swing = dir > 0 ? Math.min(swing, c.l[k]) : Math.max(swing, c.h[k]);
        let stop = opt.stopMode === 'entry' ? NaN : swing - dir * opt.stopOff * u;
        if (!isFinite(stop) || (entry - stop) * dir <= 0) stop = entry - dir * opt.stopReserve / 100 * entry;
        if (Math.abs(entry - stop) > opt.stopCap / 100 * entry) stop = entry - dir * opt.stopCap / 100 * entry;
        const target = cas[cas.length - 1] - dir * opt.targetOff * u;
        if ((target - entry) * dir <= 0) return null;
        const takes = [];
        for (let k = 1; k <= opt.grid; k++) takes.push(entry + (target - entry) * opt.gridSpan * k / opt.grid);
        return { i, dir, entry, stop, target, takes, level: cas[0], cas, natr, u };
    }

    // Ведення угоди з свічки i (вхід) до виходу. Песимістично: якщо в одній свічці і стоп, і тейк — спершу стоп.
    // На свічці входу стоп і тейки — лише за закриттям. Повертає результат у % від суми угоди (з комісіями).
    function manage(c, p, opt) {
        const share = opt.gridPct / 100 / p.takes.length, d = p.dir;
        let left = 1, pnl = 0, fills = 0, stop = p.stop, kind = 'stop', best = p.entry, reason = 'end', exitI = c.t.length - 1;
        const exitAt = (px, frac, fee) => { pnl += frac * ((px - p.entry) * d / p.entry * 100 - fee); left -= frac; };
        const taker = px => px * (1 - d * opt.slipPct / 100);
        const moveStop = (to, k) => { if ((to - stop) * d > 0) { stop = to; kind = k; } };
        for (let j = p.i; j < c.t.length; j++) {
            const first = j === p.i;
            const lo = first ? c.c[j] : (d > 0 ? c.l[j] : c.h[j]);
            const hi = first ? c.c[j] : (d > 0 ? c.h[j] : c.l[j]);
            const stopNow = stop;                                   // стоп, що стояв на початку свічки
            if (opt.optimistic) fill(hi);                           // перевірка чутливості: спершу тейки
            if (left <= 1e-9) { reason = 'takes'; exitI = j; break; }
            if ((lo - stopNow) * d <= 0) { exitAt(taker(first ? c.c[j] : stopNow), left, opt.takerPct); reason = kind; exitI = j; break; }
            if (!first && c.t[j] - c.t[p.i] <= opt.fakeMin && (p.level - c.c[j]) * d >= opt.fakeNatr * p.u) {
                exitAt(taker(c.c[j]), left, opt.takerPct); reason = 'fake'; exitI = j; break;
            }
            fill(hi);
            if (left <= 1e-9) { reason = 'takes'; exitI = j; break; }
            if (c.t[j] - c.t[p.i] >= opt.timerMin) { exitAt(taker(c.c[j]), left, opt.takerPct); reason = 'timer'; exitI = j; break; }
            best = d > 0 ? Math.max(best, hi) : Math.min(best, hi);
            if ((best - p.entry) * d >= opt.trailFrom * p.u && (!opt.trailAfterTp || fills > 0)) moveStop(best - d * opt.trailNatr * p.u, 'trail');
        }
        if (left > 1e-9 && reason === 'end') exitAt(c.c[exitI], left, opt.takerPct);
        return { ret: pnl - opt.takerPct, fills, reason, exitI, riskPct: Math.abs(p.entry - p.stop) / p.entry * 100 };

        function fill(hi) {
            while (fills < p.takes.length && (hi - p.takes[fills]) * d >= 0) {
                exitAt(p.takes[fills], share, opt.makerPct); fills++;
                if (fills === opt.beAfter) moveStop(p.entry * (1 + d * opt.beOff / 100), 'be');
            }
        }
    }

    // Усі угоди однієї монети за історією: одна позиція за раз, пауза після угоди.
    // c — { t, o, h, l, c, v } (типізовані масиви, t — хвилини, v — обсяг у $). from/to — межі входів (хв).
    function runSymbol(c, userOpt = {}, from = -Infinity, to = Infinity) {
        const opt = Object.assign({}, DEFAULTS, userOpt);
        const n = c.t.length, trades = [];
        const st = { natr: natrSeries(c, 14, opt.natrTf), levels: makeLevels(opt), vol24: 0, pauseUntil: -Infinity, lastEntry: null,
            lossRow: 0, entries: [] };
        let vi = 0;
        for (let i = 0; i < n; i++) {
            if (i > 0 && c.t[i] >= from && c.t[i] < to) {
                const p = signal(c, i, st, opt);
                if (p) {
                    const r = manage(c, p, opt);
                    trades.push({ t: c.t[i], tx: c.t[r.exitI], dir: p.dir, entry: p.entry, stop: p.stop, target: p.target,
                        natr: p.natr, levels: p.cas.length, ...r });
                    st.lastEntry = { t: c.t[i], p: p.entry };
                    afterTrade(st, trades[trades.length - 1], opt);
                    for (let k = i; k <= r.exitI; k++) step(k);
                    i = r.exitI;
                    continue;
                }
            }
            step(i);
        }
        return trades;

        function step(k) {
            st.vol24 += c.v[k];
            while (c.t[vi] <= c.t[k] - 1440) st.vol24 -= c.v[vi++];
            st.levels.update(c, k, st.natr[k]);
        }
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

    const api = { DEFAULTS, natrSeries, makeLevels, cascade, signal, manage, runSymbol, afterTrade, dayFull, portfolio, stats };
    if (typeof module !== 'undefined' && module.exports) module.exports = api;
    else root.BosCore = api;
})(typeof window !== 'undefined' ? window : globalThis);
