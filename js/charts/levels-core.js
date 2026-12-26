// Автоматичні рівні для графіків: горизонтальні рівні підтримки й опору та трендові лінії.
// Принцип (як описано в публічній документації скрінерів графіків): локальні максимуми й мінімуми, яких ціна торкалася
// кілька разів без пробою; близькі екстремуми об'єднуються, у рівня росте лічильник дотиків. Трендова лінія —
// через три екстремуми, які лежать на ній у межах допуску, і ціна між ними лінію не пробивала.
// Без DOM і мережі. Тести: tests/levels-core.test.js.
(function (root) {
    'use strict';

    // Допуск злиття рівнів і дотику до трендової лінії, частка ціни, за таймфреймом
    const MERGE_TOL = { '1m': 0.002, '3m': 0.0025, '5m': 0.003, '15m': 0.004, '30m': 0.005, '1h': 0.006, '2h': 0.0075, '4h': 0.009, '6h': 0.01, '12h': 0.0115, '1d': 0.0125, '1w': 0.025, '1M': 0.05 };
    const TREND_TOL = { '1m': 0.0005, '3m': 0.0007, '5m': 0.0008, '15m': 0.0012, '30m': 0.0016, '1h': 0.002, '2h': 0.003, '4h': 0.004, '6h': 0.0045, '12h': 0.005, '1d': 0.006, '1w': 0.012, '1M': 0.025 };

    // Локальні екстремуми: свічка з найвищим максимумом (найнижчим мінімумом) серед сусідів на radius свічок у кожен бік.
    // Останні skipLast свічок не беремо — екстремум там ще не підтверджений.
    function pivots(candles, radius = 5, skipLast = 5) {
        const out = [];
        const n = (candles || []).length;
        for (let i = radius; i < n - Math.max(radius, skipLast); i++) {
            let hi = true, lo = true;
            for (let k = i - radius; k <= i + radius; k++) {
                if (k === i) continue;
                if (candles[k].high >= candles[i].high) hi = false;
                if (candles[k].low <= candles[i].low) lo = false;
                if (!hi && !lo) break;
            }
            if (hi) out.push({ i, price: candles[i].high, kind: 'high' });
            if (lo) out.push({ i, price: candles[i].low, kind: 'low' });
        }
        return out;
    }

    // Горизонтальні рівні: екстремуми, близькі за ціною (у межах tol), зливаються в один рівень з лічильником дотиків.
    // Рівень живий, доки ціна після останнього дотику не закрилася за ним далі допуску. Повертає рівні з ≥ minTouches,
    // найсильніші першими (більше дотиків, потім ближче до поточної ціни).
    function findLevels(candles, opts = {}) {
        const tf = opts.tf || '15m';
        const tol = opts.tol || MERGE_TOL[tf] || 0.004;
        const minTouches = Math.max(1, opts.minTouches || 2);
        const maxLevels = opts.maxLevels || 6;
        const list = candles || [];
        if (list.length < 20) return [];
        const last = list[list.length - 1].close;
        const groups = [];
        for (const p of pivots(list, opts.radius || 5, opts.skipLast || 5)) {
            const g = groups.find(x => Math.abs(x.price - p.price) / x.price <= tol);
            if (g) { g.price = (g.price * g.touches + p.price) / (g.touches + 1); g.touches++; g.lastI = Math.max(g.lastI, p.i); g.kinds.add(p.kind); }
            else groups.push({ price: p.price, touches: 1, lastI: p.i, firstI: p.i, kinds: new Set([p.kind]) });
        }
        const alive = groups.filter(g => {
            // пробій: після останнього дотику закриття по інший бік рівня далі допуску, і ціна не повернулась
            const above = last >= g.price;
            for (let k = g.lastI + 1; k < list.length; k++) {
                const c = list[k].close;
                if (above ? c < g.price * (1 - tol) : c > g.price * (1 + tol)) return false;
            }
            return true;
        });
        return alive.filter(g => g.touches >= minTouches)
            .map(g => ({ price: g.price, touches: g.touches, kind: g.price >= last ? 'resistance' : 'support', distPct: (g.price - last) / last * 100 }))
            .sort((a, b) => b.touches - a.touches || Math.abs(a.distPct) - Math.abs(b.distPct))
            .slice(0, maxLevels);
    }

    // Трендові лінії через три екстремуми одного виду (мінімуми — лінія підтримки, максимуми — опору).
    // Лінія: ціна(i) = a + b·i. Три точки в межах tol від лінії, жодне закриття між першою точкою й кінцем не за лінією
    // далі tol. Повертає до maxLines найсвіжіших ліній { i1, p1, i2, p2, kind, touches }.
    function findTrendLines(candles, opts = {}) {
        const tf = opts.tf || '15m';
        const tol = opts.tol || TREND_TOL[tf] || 0.0012;
        const maxLines = opts.maxLines || 2;
        const list = candles || [];
        if (list.length < 30) return [];
        const piv = pivots(list, opts.radius || 4, opts.skipLast || 3);
        const out = [];
        for (const kind of ['low', 'high']) {
            const pts = piv.filter(p => p.kind === kind).slice(-12);       // свіжі екстремуми, щоб перебір лишався дешевим
            for (let x = 0; x < pts.length; x++) for (let y = x + 1; y < pts.length; y++) {
                const A = pts[x], B = pts[y];
                const b = (B.price - A.price) / (B.i - A.i), a = A.price - b * A.i;
                if (kind === 'low' ? b <= 0 : b >= 0) continue;           // підтримка росте, опір спадає
                const on = pts.filter(p => Math.abs(p.price - (a + b * p.i)) / (a + b * p.i) <= tol);
                if (on.length < 3) continue;
                let broken = false;
                for (let k = A.i; k < list.length && !broken; k++) {
                    const line = a + b * k, c = list[k].close;
                    if (kind === 'low' ? c < line * (1 - tol) : c > line * (1 + tol)) broken = true;
                }
                if (broken) continue;
                out.push({ i1: A.i, p1: A.price, i2: list.length - 1, p2: a + b * (list.length - 1), kind: kind === 'low' ? 'support' : 'resistance', touches: on.length, lastTouch: Math.max(...on.map(p => p.i)) });
            }
        }
        // одна лінія на вид: найбільше дотиків, потім найсвіжіший дотик; без дублів через ті самі точки
        const best = {};
        for (const l of out) {
            const cur = best[l.kind];
            if (!cur || l.touches > cur.touches || (l.touches === cur.touches && l.lastTouch > cur.lastTouch)) best[l.kind] = l;
        }
        return Object.values(best).slice(0, maxLines);
    }

    const api = { MERGE_TOL, TREND_TOL, pivots, findLevels, findTrendLines };
    if (typeof module !== 'undefined' && module.exports) module.exports = api;
    else root.LevelsCore = api;
})(typeof window !== 'undefined' ? window : globalThis);
