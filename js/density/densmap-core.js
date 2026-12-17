// Карта плотностей «кола»: усі плотності ринку навколо ціни. Центр — поточна ціна кожної монети, відстань від центру —
// відстань заявки до ціни у %, заявки покупців — у нижній половині, продавців — у верхній; розмір кола — сума заявки;
// золота обвідка — роз'їдання довше 10 хв. Чисті функції без DOM. Тести: tests/densmap-core.test.js.
(function (root) {
    'use strict';

    // Стабільний кут для монети, щоб кола не стрибали між оновленнями (простий хеш назви → 0…1)
    function hash01(s) {
        let h = 2166136261;
        for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619); }
        return ((h >>> 0) % 10000) / 10000;
    }

    // walls: [{ symbol, side: 'bid'|'ask', usd, distPct, eatMin }]. Повертає кола { x, y, r, wall, gold } у межах w×h
    // і радіуси кілець 1% і 5% (або maxDist, якщо менше).
    function layout(walls, w, h, maxDist = 5) {
        const cx = w / 2, cy = h / 2, R = Math.max(10, Math.min(w, h) / 2 - 24);
        const md = Math.max(0.05, maxDist);
        const list = (walls || []).filter(x => x && Number.isFinite(x.distPct) && x.distPct <= md && Number.isFinite(x.usd) && x.usd > 0);
        const maxUsd = list.reduce((m, x) => Math.max(m, x.usd), 0) || 1;
        const rad = d => Math.sqrt(Math.max(0, d) / md) * R;            // корінь: близькі до ціни заявки не злипаються в центрі
        const items = list.map(wl => {
            // кут у своїй половині: покупці знизу (0…π), продавці зверху (π…2π), з відступом від горизонталі
            const t = 0.08 + 0.84 * hash01(wl.symbol + '|' + wl.side + '|' + Math.round(wl.price || 0));
            const a = wl.side === 'bid' ? t * Math.PI : Math.PI + t * Math.PI;
            const d = rad(wl.distPct);
            return { x: cx + Math.cos(a) * d, y: cy + Math.sin(a) * d, r: 5 + 16 * Math.sqrt(wl.usd / maxUsd), wall: wl, gold: typeof wl.eatMin === 'number' && wl.eatMin > 10 };
        });
        items.sort((a, b) => b.r - a.r);        // великі знизу, малі зверху — так малі не ховаються
        return { cx, cy, R, rings: [1, 5].filter(p => p <= md).map(p => ({ pct: p, r: rad(p) })), items };
    }

    // Коло під точкою (найменше зверху)
    function hit(items, x, y) {
        for (let i = items.length - 1; i >= 0; i--) {
            const it = items[i];
            if ((x - it.x) ** 2 + (y - it.y) ** 2 <= (it.r + 2) ** 2) return it;
        }
        return null;
    }

    const api = { hash01, layout, hit };
    if (typeof module !== 'undefined' && module.exports) module.exports = api;
    else root.DensMap = api;
})(typeof window !== 'undefined' ? window : globalThis);
