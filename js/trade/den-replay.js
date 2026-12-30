// Стратегії від плотності на зібраній історії стакана (таблиця book_history, збирач market/history.mjs).
// Сигнали рахує той самий код, що й серверний бот (supabase/functions/bot/den-live.mjs, передається як DN): тут лише відтворюється стакан.
// Знімок зроблено всередині хвилини m, тож вхід — за відкриттям свічки m+1; ведення угоди — StratCore / BosCore, як в інших стратегій.
// Без DOM і мережі. Тести: tests/den-replay.test.mjs.
(function (root) {
    'use strict';

    const SLIP = 0.02;
    const valid = s => !!s && s.p > 0 && Array.isArray(s.f) && Array.isArray(s.w) && Array.isArray(s.g);

    // Знімок → книга для den-live.mjs: лише відомі рівні й край, далі якого бот не бачив. known — ціни, про які є запис
    function bookOf(s) {
        const rows = [...s.w.map(w => [w[0], w[1]]), ...s.g], known = new Set(rows.map(r => r[0]));
        const side = sign => rows.filter(r => r[0] * sign > 0).map(r => [Math.abs(r[0]), r[1]]).sort((a, b) => sign * (b[0] - a[0]));
        const bids = side(1), asks = side(-1);
        if (!bids.length || bids[bids.length - 1][0] !== s.f[0]) bids.push([s.f[0], 0]);
        if (!asks.length || asks[asks.length - 1][0] !== s.f[1]) asks.push([s.f[1], 0]);
        return { bids, asks, snap: s, known };
    }
    // Заміна Density.detect: заявки вже знайдені збирачем за тими самими правилами, лишається відсіяти за межами профілю
    const D = {
        detect(bk, o) {
            const m = bk.snap.p, out = bk.snap.w.map(([k, qty, ratio]) => ({ side: k > 0 ? 'bid' : 'ask', price: Math.abs(k), qty, ratio, usd: Math.abs(k) * qty, distPct: Math.abs(Math.abs(k) / m - 1) * 100 }))
                .filter(w => w.usd >= o.minUsd && w.ratio >= o.minRatio && w.distPct <= o.maxDistPct);
            return ['bid', 'ask'].flatMap(s => out.filter(w => w.side === s).sort((a, b) => b.usd - a.usd).slice(0, o.perSide));
        }
    };
    // Ціна в межах книги, але запису про неї немає — невідомо, а не «заявка зникла»
    const unknown = (bk, w) => !bk.known.has(w.side === 'bid' ? w.price : -w.price) && (w.side === 'bid' ? w.price >= bk.snap.f[0] : w.price <= bk.snap.f[1]);

    // c — свічки 1 хв StratCore.columns; snaps — Map хвилина → знімок. Повертає угоди у форматі StratCore.run
    function run({ S, B, DN }, id, c, snaps, prof, from = -Infinity, to = Infinity, exits = null) {
        const pr = S.profile(id, prof), natr = B.natrSeries(c, 14, 5), tick = exits ? S.tickOf(c) : 0, trades = [];
        let ts = null, wall = null, opt = null, mem = [], pauseUntil = -Infinity;
        const finish = (r, reason) => {
            const p = ts.p;
            trades.push({ t: c.t[p.i], tx: c.t[r.exitI], dir: p.dir, entry: p.entry, stop: p.stop, target: p.target, natr: p.natr, ...r, reason: reason || r.reason });
            pauseUntil = c.t[r.exitI] + pr.pause; ts = null; wall = null;
        };
        for (let i = 2; i < c.t.length; i++) {
            const m = c.t[i], raw = snaps.get(m - 1), bk = valid(raw) ? bookOf(raw) : null;
            if (ts && wall && bk && !unknown(bk, wall) && DN.wallGone(bk, wall)) {         // заявка зникла — вихід ринком
                const px = c.o[i] * (1 - ts.p.dir * SLIP / 100);
                finish(B.closeTrade(ts, { t: { length: i + 1 }, c: { [i]: px } }, opt), 'wall');
            }
            if (!ts && bk && m - 1 >= pauseUntil && m >= from && m < to) {
                let sig;
                if (id === 'denBreak') {
                    const skip = mem.filter(w => unknown(bk, w) && m - 1 - w.at <= DN.WALL_TTL_MIN);     // запису немає — памʼятаємо як було
                    const r = DN.breakStep(D, bk, raw.p, pr, mem.filter(w => !unknown(bk, w)), m - 1);
                    mem = [...skip, ...r.list]; sig = r.sig;
                }
                else sig = DN.bounceSig(D, bk, raw.p, pr);
                const p = sig && natr[i - 2] > 0 ? S.plan(i, sig, c.o[i], natr[i - 2], pr, exits, tick) : null;
                if (p) { opt = S.mgOpt(pr, exits, p, tick); ts = B.openTrade(p, opt); wall = sig.wall || null; }
            }
            if (ts && B.tradeStep(ts, c, i, opt)) finish(B.closeTrade(ts, c, opt));
        }
        if (ts) finish(B.closeTrade(ts, c, opt));
        return trades;
    }

    const api = { bookOf, detect: D.detect, unknown, run };
    if (typeof module !== 'undefined' && module.exports) module.exports = api;
    else root.DenReplay = api;
})(typeof window !== 'undefined' ? window : globalThis);
