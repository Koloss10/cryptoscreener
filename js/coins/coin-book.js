// Стакан поруч із графіком монети (вигляд «Багато графіків»): шість рівнів з кожного боку з публічного
// стакану Binance Futures, раз на 4 с і лише коли вкладка «Монети» на екрані. Нічого не надсилає.
(function () {
    'use strict';

    const REST = 'https://fapi.binance.com/fapi/v1/depth?limit=100&symbol=';
    const STEP = 0.0005, LEVELS = 6, EVERY_MS = 4000;
    let busy = false;

    const active = () => {
        const view = document.getElementById('view-coins');
        return document.documentElement.dataset.look === 'grid' && !document.hidden && !!view && !view.classList.contains('hidden');
    };
    function paint(box, book) {
        const step = +book.bids[0][0] * STEP;
        const asks = window.LooksCore.bookLevels(book.asks, 'ask', step, LEVELS);
        const bids = window.LooksCore.bookLevels(book.bids, 'bid', step, LEVELS);
        const max = Math.max(...asks.map(l => l.usd), ...bids.map(l => l.usd));
        const row = (l, tone) => `<div><i class="${tone}" style="width:${(l.usd / max * 100).toFixed(0)}%"></i><span class="${tone}">${window.fmt(l.price)}</span><span>${window.fmtK(l.usd)}</span></div>`;
        box.innerHTML = [...asks].reverse().map(l => row(l, 'dn')).join('') + `<p>${window.fmt(+book.bids[0][0])}</p>` + bids.map(l => row(l, 'up')).join('');
    }
    async function tick() {
        const box = document.getElementById('coBook');
        if (!box) return;
        const sym = active() && window.coinsSymbol ? window.coinsSymbol() : null;
        if (!sym) { box.hidden = true; return; }
        if (busy) return;
        busy = true;
        try {
            const r = await fetch(REST + encodeURIComponent(sym));
            const book = r.ok ? await r.json() : null;
            const ok = !!(book && book.bids && book.bids.length && book.asks && book.asks.length) && window.coinsSymbol() === sym;
            box.hidden = !ok;                           // Binance мовчить — графік займає всю ширину
            if (ok) paint(box, book);
        } catch (e) { box.hidden = true; }
        finally { busy = false; }
    }
    window.addEventListener('DOMContentLoaded', () => {
        if (document.documentElement.dataset.look !== 'grid') return;
        setInterval(tick, EVERY_MS);
        window.addEventListener('hashchange', tick);
        document.addEventListener('click', () => setTimeout(tick, 300));
    });
})();
