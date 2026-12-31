// Вигляди Scope: «Термінал», «Стрічка», «Багато графіків». Чисті обчислення без DOM і мережі.
// Тести: tests/looks-core.test.js.
(function (root) {
    'use strict';

    const LOOKS = { terminal: 'Термінал', feed: 'Стрічка', grid: 'Багато графіків' };
    const normalizeLook = v => (Object.prototype.hasOwnProperty.call(LOOKS, v) ? v : 'terminal');

    // Драбина плотностей: продавці (вище ціни) від дальнього до ближнього, покупці (нижче) від ближнього до дальнього
    function ladder(list, limit) {
        const take = side => list.filter(w => w.side === side).sort((a, b) => b.usd - a.usd).slice(0, limit || 8);
        const asks = take('ask').sort((a, b) => b.distPct - a.distPct);
        const bids = take('bid').sort((a, b) => a.distPct - b.distPct);
        return { asks, bids, max: Math.max(0, ...asks.map(w => w.usd), ...bids.map(w => w.usd)) };
    }

    // Теплокарта: монета × відстань до ціни
    const EDGES = [0.2, 0.5, 1, Infinity];
    function matrix(list, limit) {
        const by = new Map();
        for (const w of list) {
            const row = by.get(w.symbol) || { symbol: w.symbol, sums: EDGES.map(() => ({ bid: 0, ask: 0 })) };
            row.sums[EDGES.findIndex(e => w.distPct <= e)][w.side] += w.usd;
            by.set(w.symbol, row);
        }
        const rows = [...by.values()].map(r => ({
            symbol: r.symbol,
            cells: r.sums.map(s => (s.bid + s.ask ? { usd: s.bid + s.ask, side: s.ask > s.bid ? 'ask' : 'bid' } : null))
        }));
        const top = r => Math.max(0, ...r.cells.map(c => (c ? c.usd : 0)));
        rows.sort((a, b) => top(b) - top(a));
        const shown = rows.slice(0, limit || 12);
        return { rows: shown, max: Math.max(0, ...shown.map(top)) };
    }

    // Стакан біля графіка: заявки збираються у кроки step (у ціні) від найкращої ціни
    function bookLevels(levels, side, step, n) {
        if (!levels.length || !(step > 0)) return [];
        const best = +levels[0][0], out = [];
        for (const [p, q] of levels) {
            const price = +p, i = Math.floor(Math.abs(price - best) / step);
            if (i >= n) break;
            const lv = out[i] || (out[i] = { price: side === 'ask' ? best + i * step : best - i * step, usd: 0 });
            lv.usd += price * +q;
        }
        return out.filter(Boolean);
    }

    const api = { LOOKS, normalizeLook, ladder, matrix, bookLevels, EDGES };
    if (typeof module !== 'undefined' && module.exports) module.exports = api;
    else root.LooksCore = api;
})(typeof window !== 'undefined' ? window : globalThis);
