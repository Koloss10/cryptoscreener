// «Мої угоди» на графіку монети: рядки bot_trades → позначки входу й виходу та рівні відкритої угоди. Без DOM і мережі.
(function (root) {
    'use strict';

    const num = v => (v === null || v === undefined || v === '' || !Number.isFinite(Number(v)) ? null : Number(v));
    const time = v => { const t = Date.parse(v); return Number.isFinite(t) ? t : null; };

    // угода без часу або ціни входу позначки не має; закрита без ціни виходу — лише вхід
    function marks(rows, sym) {
        const out = [];
        for (const r of rows || []) {
            if (r.symbol !== sym || !['open', 'closed'].includes(r.status)) continue;
            const t = time(r.opened_at) ?? time(r.created_at), p = num(r.entry);
            if (t === null || !(p > 0)) continue;
            const open = r.status === 'open', t2 = open ? null : time(r.closed_at), p2 = open ? null : num(r.exit);
            const exit = t2 !== null && p2 > 0 ? { t: t2, p: p2 } : null;
            out.push({ long: r.side === 'long', open, entry: { t, p }, exit, pnl: open ? null : num(r.pnl),
                sl: open && num(r.sl) > 0 ? num(r.sl) : null, tp: open && num(r.tp) > 0 ? num(r.tp) : null });
        }
        return out;
    }

    // ручні ордери демо-рахунку (manual_fills) → позначки: покупка чи продаж, відкриття чи закриття
    const fills = (rows, sym) => (rows || []).filter(r => r.symbol === sym && time(r.t) !== null && num(r.price) > 0)
        .map(r => ({ buy: r.side === 'buy', closing: !!r.closing, t: time(r.t), p: num(r.price) }));

    // час угоди → початок її свічки: інакше позначка стала б праворуч від своєї свічки
    function candleTime(candles, t) {
        const list = candles || [];
        if (!list.length || t < list[0].time) return null;
        const dt = list.length > 1 ? list[1].time - list[0].time : 60e3;
        if (t >= list[list.length - 1].time + dt) return null;
        let lo = 0, hi = list.length - 1;
        while (lo < hi) { const m = (lo + hi + 1) >> 1; if (list[m].time <= t) lo = m; else hi = m - 1; }
        return lo;
    }

    const api = { marks, fills, candleTime };
    if (typeof module !== 'undefined' && module.exports) module.exports = api;
    else root.MyTradesCore = api;
})(typeof window !== 'undefined' ? window : globalThis);
