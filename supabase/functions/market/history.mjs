// Історія стакана: стислий хвилинний знімок кожної монети зі списку, з якого можна відтворити стратегії від плотності
// (js/trade/den-replay.js) і показати стакан у симуляторі. Рахуємо за тими самими 200 рівнями, що й бот (den-live.mjs).
// Знімок монети: p — середня ціна; f — [край покупців, край продавців]; w — великі заявки [±ціна, кількість, у скільки разів більша за звичайну];
// g — скільки лишилось від заявок, побачених раніше: [±ціна, кількість]; s — сума заявок у тис. $ не далі STEPS % (покупці, потім продавці).
// Знак ціни: + покупець, − продавець. Без мережі й бази; тести — tests/market-server.test.mjs.

export const HISTORY_COINS = ['BTCUSDT', 'ETHUSDT', 'SOLUSDT', 'BNBUSDT', 'XRPUSDT', 'DOGEUSDT', 'HYPEUSDT', 'SUIUSDT', 'ADAUSDT', 'LINKUSDT', 'AVAXUSDT', 'APTUSDT'];
export const STEPS = [0.1, 0.25, 0.5, 1, 2];
const LEVELS = 200;
const OPTS = { minUsd: 50000, minRatio: 2, maxDistPct: 3, perSide: 4 };   // найм'якші межі стратегій: суворіші профілі — підмножина
const TTL_MIN = 180, TRACK_MAX = 16, EMPTY = 0.02;
const r = (v, n) => Number(v.toPrecision(n));

// Кількість на ціні; null — книга туди не сягає
function qtyAt(levels, price, bid) {
    const far = levels[levels.length - 1][0];
    if (bid ? price < far : price > far) return null;
    const hit = levels.find(l => l[0] === price);
    return hit ? hit[1] : 0;
}

// track — заявки з минулих хвилин [[±ціна, найбільша кількість, хвилина появи]]. Повертає { snap, track }
export function bookSnap(D, full, track, nowMin) {
    const bk = { bids: full.bids.slice(0, LEVELS), asks: full.asks.slice(0, LEVELS) }, p = (bk.bids[0][0] + bk.asks[0][0]) / 2;
    const walls = D.detect(bk, OPTS).map(w => [w.side === 'bid' ? w.price : -w.price, r(w.qty, 7), r(w.ratio, 4)]);
    const now = new Set(walls.map(w => w[0])), left = [], keep = [];
    for (const [key, q0, at] of track || []) {
        if (nowMin - at > TTL_MIN) continue;
        const q = qtyAt(key > 0 ? bk.bids : bk.asks, Math.abs(key), key > 0);
        if (q !== null && !now.has(key)) left.push([key, r(q, 7)]);
        if (q === null || q > EMPTY * q0) keep.push([key, Math.max(q0, q || 0), at]);     // зникла: 0 записано один раз, далі не стежимо
    }
    const known = new Set(keep.map(x => x[0]));
    for (const w of walls) if (!known.has(w[0])) keep.push([w[0], w[1], nowMin]);
    const sum = (list, k) => Math.round(list.reduce((a, [x, q]) => a + (Math.abs(x / p - 1) * 100 <= k ? x * q : 0), 0) / 1000);
    return {
        snap: { p: r(p, 8), f: [bk.bids[bk.bids.length - 1][0], bk.asks[bk.asks.length - 1][0]], w: walls, g: left, s: [...STEPS.map(k => sum(bk.bids, k)), ...STEPS.map(k => sum(bk.asks, k))] },
        track: keep.slice(-TRACK_MAX)
    };
}

export function historyRow(D, books, saved, nowMin) {
    const fresh = saved && nowMin - saved.t <= 10 ? saved.track : {}, d = {}, track = {};
    for (const s of HISTORY_COINS) {
        const bk = books.get(s);
        if (!bk) { if (fresh[s]) track[s] = fresh[s]; continue; }
        const x = bookSnap(D, bk, fresh[s], nowMin);
        d[s] = x.snap; track[s] = x.track;
    }
    return { row: { t: nowMin, d }, state: { t: nowMin, track } };
}
