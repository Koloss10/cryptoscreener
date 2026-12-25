// Дані серверного збирача ринку (функція market, 24/7) → формат, який уже показують «Плотності» й «Формації».
// Чисті функції без DOM і мережі. Тести: tests/market-core.test.js.
(function (root) {
    'use strict';

    const MIN = 60000;
    const STALE_MS = 5 * MIN;          // збирач пише щохвилини; старіше — кажемо, що дані застаріли
    const SIDES = ['bid', 'ask'], STATUSES = ['open', 'win', 'loss', 'expired', 'unknown'];
    const num = v => typeof v === 'number' && Number.isFinite(v);
    const isStale = (at, now) => !num(at) || now - at > STALE_MS;

    // Знімок 'dens' → плотності у форматі density-feed.getAll()
    function walls(data, now) {
        if (!data || !Array.isArray(data.walls)) return [];
        const cover = data.cover || {};
        return data.walls.filter(w => w && typeof w.symbol === 'string' && SIDES.includes(w.side) && [w.price, w.usd, w.ratio, w.distPct, w.firstSeen, w.seenAt].every(num)).map(w => {
            const c = cover[w.symbol];
            return { ...w, eatMin: num(w.eatMin) ? w.eatMin : null, ageMs: Math.max(0, now - w.firstSeen), updatedAt: w.seenAt,
                coverage: Array.isArray(c) && c.every(num) ? { bidPct: c[0], askPct: c[1] } : null };
        });
    }

    // Знімок 'fstats' → { 1: { тип: рядок }, 7: …, 30: … } у форматі Formations.stats
    function stats(data, style) {
        const out = { 1: {}, 7: {}, 30: {} };
        for (const r of (data && Array.isArray(data.rows) ? data.rows : [])) {
            if (!r || r.style !== style || !out[r.days]) continue;
            const done = r.wins + r.losses;
            out[r.days][r.type] = { n: r.n, open: r.open, unknown: r.unknown, wins: r.wins, losses: r.losses, expired: r.expired,
                winrate: done ? r.wins / done * 100 : null, avgR: num(r.avg_r) ? r.avg_r : null, avgNetR: num(r.avg_net_r) ? r.avg_net_r : null };
        }
        return out;
    }

    // Рядки formation_signals → сигнали сторінки
    function signals(rows, types) {
        return (Array.isArray(rows) ? rows : []).filter(r => r && types[r.type] && ['long', 'short'].includes(r.side) && STATUSES.includes(r.status)
            && [r.t, r.entry, r.stop, r.take].every(num) && (r.status === 'open' || r.status === 'unknown' || num(r.r)))
            .map(r => ({ id: r.id, symbol: r.symbol, type: r.type, side: r.side, style: r.style, time: r.t, entry: r.entry, stop: r.stop, take: r.take, status: r.status, r: r.r }));
    }

    // «Стоїть»: секунди, хвилини, години, дні
    function ageText(ms) {
        if (ms < MIN) return Math.round(ms / 1000) + ' с';
        if (ms < 120 * MIN) return Math.round(ms / MIN) + ' хв';
        if (ms < 48 * 60 * MIN) return Math.round(ms / (60 * MIN)) + ' год';
        return Math.round(ms / (24 * 60 * MIN)) + ' дн';
    }

    const api = { STALE_MS, isStale, walls, stats, signals, ageText };
    if (typeof module !== 'undefined' && module.exports) module.exports = api;
    else root.MarketCore = api;
})(typeof window !== 'undefined' ? window : globalThis);
