// Арбітраж ф'ючерсів між біржами на суму користувача: купити там, де дешевше, водночас продати там, де дорожче.
// Середні ціни — за справжніми книгами ордерів, від різниці віднято комісії чотирьох ринкових угод (відкрити й закрити обидві ноги).
// Чисті функції без DOM і мережі. Тести: tests/arb-core.test.js.
(function (root) {
    'use strict';

    // Звичайні ринкові комісії без знижок, %; у кожного рахунку можуть бути інші — користувач змінює їх у формі
    const FEES = { binance: 0.05, bybit: 0.055, okx: 0.05, bitget: 0.06, gate: 0.05, hyper: 0.045, aster: 0.04 };
    const MAX_FEE = 1;
    const ODD_PRICE = 0.2;          // ціна далі за 20 % від медіани — швидше інша монета з такою ж назвою, ніж вигода

    // Ринкова угода на usd доларів по боці книги: середня ціна і чи вистачило заявок
    function walk(levels, usd) {
        let left = usd, qty = 0, last = null;
        for (const [p, q] of levels || []) {
            const take = Math.min(left, p * q);
            qty += take / p; left -= take; last = p;
            if (left <= 1e-9) break;
        }
        const spent = usd - left;
        return { avg: qty > 0 ? spent / qty : null, filled: spent, full: left <= 1e-9, last };
    }

    const median = v => { const s = v.slice().sort((a, b) => a - b), m = s.length >> 1; return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2; };

    // books: { біржа: { bids, asks } }, fees: { біржа: % }, funding: { біржа: частка за нарахування }
    function plan({ books, usd, fees = FEES, funding = {} }) {
        const list = Object.keys(books).filter(ex => books[ex]).map(ex => {
            const b = books[ex], mid = (b.bids[0][0] + b.asks[0][0]) / 2;
            return { ex, mid, buy: walk(b.asks, usd), sell: walk(b.bids, usd) };
        });
        const med = list.length ? median(list.map(x => x.mid)) : null;
        const legs = list.map(x => ({ ...x, odd: list.length > 2 && Math.abs(x.mid / med - 1) > ODD_PRICE }));
        const routes = [];
        for (const a of legs) for (const b of legs) {
            if (a.ex === b.ex || a.odd || b.odd) continue;
            const gross = (b.sell.avg / a.buy.avg - 1) * 100;
            const cost = 2 * (fees[a.ex] + fees[b.ex]);
            const fa = funding[a.ex], fb = funding[b.ex];
            routes.push({ buy: a.ex, sell: b.ex, buyPx: a.buy.avg, sellPx: b.sell.avg, gross, fees: cost, net: gross - cost, netUsd: usd * (gross - cost) / 100,
                full: a.buy.full && b.sell.full, funding: Number.isFinite(fa) && Number.isFinite(fb) ? (fb - fa) * 100 : null });
        }
        return { legs, routes: routes.sort((x, y) => Number(y.full) - Number(x.full) || y.net - x.net) };
    }

    function normalizeFees(raw) {
        const out = {};
        for (const [ex, def] of Object.entries(FEES)) { const v = Number(raw && raw[ex]); out[ex] = raw && raw[ex] !== '' && raw[ex] !== null && Number.isFinite(v) && v >= 0 && v <= MAX_FEE ? v : def; }
        return out;
    }

    const api = { FEES, walk, plan, normalizeFees };
    if (typeof module !== 'undefined' && module.exports) module.exports = api;
    else root.ArbCore = api;
})(typeof window !== 'undefined' ? window : globalThis);
