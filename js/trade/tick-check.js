// Перевірка угод по тиках: хвилинна свічка не каже, що було раніше — стоп чи тейк, і рахує це на гірше. Тут для хвилин, де це важливо,
// беремо справжні угоди біржі (Binance Futures aggTrades) і ведемо угоду від тику до тику. Решта хвилин — як звичайно.
// Без DOM; тики читає передана функція. Тести: tests/tick-check.test.js.
(function (root) {
    'use strict';

    const LAST = 40;                 // скільки останніх угод перевіряємо: кожна — кілька запитів до біржі
    const PAGE = 1000, GAP_MS = 900, MAX_PAGES = 12;     // запит важить 20 з 2400 на хвилину

    // Чи може хвилина j закрити угоду або зрушити її стоп
    function decisive(ts, c, j, opt) {
        const p = ts.p, d = p.dir;
        if (j === p.i) return true;
        const lo = d > 0 ? c.l[j] : c.h[j], hi = d > 0 ? c.h[j] : c.l[j], next = p.takes[ts.fills];
        if ((lo - ts.stop) * d <= 0 || (next !== undefined && (hi - next) * d >= 0)) return true;
        const best = d > 0 ? Math.max(ts.best, hi) : Math.min(ts.best, hi);
        return (best - p.entry) * d >= opt.trailFrom * p.u && (lo - (best - d * opt.trailNatr * p.u)) * d <= 0;
    }

    // Угода trade (StratCore.run, із полем plan і opt) від початку до кінця; ticks(хвилина) → [ціна…] за часом
    async function replay(B, c, plan, opt, ticks) {
        const mini = { t: [c.t[plan.i] - 0.5], o: [plan.entry], h: [plan.entry], l: [plan.entry], c: [plan.entry], v: [0] };
        const ts = B.openTrade({ ...plan, i: 0 }, opt);
        const push = (t, o, h, l, cl) => { mini.t.push(t); mini.o.push(o); mini.h.push(h); mini.l.push(l); mini.c.push(cl); mini.v.push(0); return B.tradeStep(ts, mini, mini.t.length - 1, opt); };
        mini.t[0] = c.t[plan.i];
        let used = 0;
        for (let j = plan.i; j < c.t.length; j++) {
            const list = decisive(ts, c, j, opt) ? await ticks(c.t[j]) : null;
            if (list && list.length) {
                used++;
                for (let k = 0; k < list.length; k++) {
                    const x = list[k], t = k === list.length - 1 ? c.t[j] : c.t[j] - 0.5;        // таймер — наприкінці хвилини
                    if (push(j === plan.i ? c.t[j] : t, x, x, x, x)) return done(j);
                }
            } else if (j === plan.i ? push(c.t[j], c.c[j], c.c[j], c.c[j], c.c[j]) : push(c.t[j], c.o[j], c.h[j], c.l[j], c.c[j])) return done(j);
        }
        return done(c.t.length - 1);
        function done(j) { const r = B.closeTrade(ts, mini, opt); return { ret: r.ret, reason: r.reason, tx: c.t[j], minutes: used }; }
    }

    // Читач тиків Binance Futures: по одній хвилині, не частіше GAP_MS між запитами
    function binanceTicks({ fetchImpl, sleep, signal, onRequest = () => {} }) {
        let last = -Infinity;
        return async (sym, minute) => {
            const start = minute * 60e3, end = start + 59999, out = [];
            let from = null;
            for (let n = 0; n < MAX_PAGES; n++) {
                const wait = last + GAP_MS - Date.now();
                if (wait > 0) await sleep(wait);
                last = Date.now();
                const r = await fetchImpl(`https://fapi.binance.com/fapi/v1/aggTrades?symbol=${sym}&limit=${PAGE}${from === null ? `&startTime=${start}&endTime=${end}` : `&fromId=${from}`}`, { signal });
                if (!r.ok) throw new Error(`Binance відповів ${r.status}`);
                const list = await r.json();
                onRequest();
                if (!Array.isArray(list)) throw new Error('Binance: незрозуміла відповідь');
                for (const x of list) if (+x.T >= start && +x.T <= end && +x.p > 0) out.push(+x.p);
                if (list.length < PAGE || +list[list.length - 1].T > end) return out;
                from = +list[list.length - 1].a + 1;
            }
            return null;             // забагато угод за хвилину: лишаємо хвилинну свічку
        };
    }

    // pairs: [{ was, now }] у % від суми угоди
    function summary(pairs) {
        const sum = k => pairs.reduce((a, x) => a + x[k], 0);
        return { n: pairs.length, was: sum('was'), now: sum('now'), better: pairs.filter(x => x.now > x.was + 0.01).length, worse: pairs.filter(x => x.now < x.was - 0.01).length };
    }

    const api = { LAST, decisive, replay, binanceTicks, summary };
    if (typeof module !== 'undefined' && module.exports) module.exports = api;
    else root.TickCheck = api;
})(typeof window !== 'undefined' ? window : globalThis);
