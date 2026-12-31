// Плотності на телефоні в трьох виглядах (profile.js ставить data-look): драбина смужками («Термінал»),
// картки з поясненням («Стрічка») або теплокарта («Багато графіків»). Повна таблиця лишається нижче.
(function () {
    'use strict';

    const L = window.LooksCore;
    const esc = s => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
    const coin = s => esc(s.replace(/USDT$/, ''));
    const usd = v => '$' + window.fmtK(v);
    const dist = w => (w.side === 'ask' ? '+' : '−') + w.distPct.toFixed(2) + '%';
    const age = w => (w.ageMs === null || w.ageMs === undefined ? '' : 'стоїть ' + window.MarketCore.ageText(w.ageMs));
    const tone = side => (side === 'bid' ? 'up' : 'dn');

    function terminal(list) {
        const { asks, bids, max } = L.ladder(list);
        const row = w => `<button type="button" class="dl-row" data-sym="${esc(w.symbol)}"><span><b>${coin(w.symbol)}</b><small>${dist(w)} до ціни</small></span><span class="dl-track"><i class="${tone(w.side)}" style="width:${(w.usd / max * 100).toFixed(1)}%"></i></span><span class="dl-num">${usd(w.usd)}<small>${age(w)}</small></span></button>`;
        return `<p class="dl-cap dn">▼ Продавці, вище ціни</p>${asks.map(row).join('')}<p class="dl-mid">поточна ціна</p>${bids.map(row).join('')}<p class="dl-cap up">▲ Покупці, нижче ціни</p>`;
    }
    function feed(list) {
        const top = [...list].sort((a, b) => b.usd - a.usd).slice(0, 10);
        const max = top.length ? top[0].usd : 1;
        return top.map(w => `<button type="button" class="dl-wall" data-sym="${esc(w.symbol)}"><span class="dl-line"><b>${coin(w.symbol)}</b><span class="dl-num ${tone(w.side)}">${w.side === 'bid' ? '▲' : '▼'} ${usd(w.usd)}</span></span><small>${w.side === 'bid' ? 'Покупці' : 'Продавці'} на $${esc(window.fmt(w.price))}, ${dist(w)} від ціни${age(w) ? ', ' + age(w) : ''}</small><span class="dl-track"><i class="${tone(w.side)}" style="width:${(w.usd / max * 100).toFixed(1)}%"></i></span></button>`).join('');
    }
    function grid(list) {
        const { rows, max } = L.matrix(list);
        const cell = c => (c ? `<span class="dl-cell ${tone(c.side)}" style="--a:${(25 + c.usd / max * 65).toFixed(0)}%">${usd(c.usd)}</span>` : '<span class="dl-cell"></span>');
        return `<p class="dl-note">Де стоять великі заявки: що яскравіша клітинка, то більша сума</p><div class="dl-heat dl-head"><span></span><span>до 0,2%</span><span>0,5%</span><span>1%</span><span>далі</span></div>${rows.map(r => `<button type="button" class="dl-heat" data-sym="${esc(r.symbol)}"><b>${coin(r.symbol)}</b>${r.cells.map(cell).join('')}</button>`).join('')}<p class="dl-note"><span class="up">■</span> покупці <span class="dn">■</span> продавці</p>`;
    }
    const VIEWS = { terminal, feed, grid };

    window.densLooks = {
        render(list, show) {
            const box = document.getElementById('dsLook');
            if (!box) return;
            const view = VIEWS[document.documentElement.dataset.look];
            box.hidden = !(show && view && list.length);
            const html = box.hidden ? '' : view(list);
            if (box._html !== html) { box.innerHTML = html; box._html = html; }     // без зайвих перемальовувань під пальцем
        }
    };
    window.addEventListener('DOMContentLoaded', () => {
        const box = document.getElementById('dsLook');
        if (box) box.addEventListener('click', e => { const b = e.target.closest('[data-sym]'); if (b) window.openFuturesChart(b.dataset.sym); });
    });
})();
