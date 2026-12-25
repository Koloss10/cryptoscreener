// Розділ «Опціони» вкладки «Бот»: BTC та ETH на Deribit. Лише показує — на входи бота не впливає.
// Відповіді великі (до 0,6 МБ), тож читаємо, лише коли розділ поруч з екраном, і не частіше ніж раз на 10 хв.
// Логіка — options-core.js. Викликає bot-watch.js: window.optPanel.sync(), hide().
(function () {
    'use strict';

    const O = window.OptionsCore;
    const $ = id => document.getElementById(id);
    const EVERY_MS = 10 * 60e3, RETRY_MS = 2 * 60e3, TIMEOUT_MS = 15e3;
    const st = { near: false, busy: false, by: {} };            // by: монета → { f, next: коли читати знову }
    const nf = (v, n) => v.toFixed(n).replace('.', ',').replace('-', '−');
    const when = t => new Date(t).toLocaleString('uk-UA', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' });
    const money = v => (v >= 1e9 ? `$${nf(v / 1e9, 1)} млрд` : `$${nf(v / 1e6, 0)} млн`);
    const exp = x => (x ? `<b>${when(x.at)}</b><small>${nf(x.part * 100, 0)} % усіх${x.usd ? `, ${money(x.usd)}` : ''}</small>` : '—');

    const ROWS = [
        ['Типовий рух за добу', f => (f.vol ? `<b>±${nf(f.vol.day, 1)} %</b>` : '—')],
        ['Очікувані коливання (DVOL)', f => (f.vol ? `<b>${nf(f.vol.v, 0)}</b>${f.vol.d === null ? '' : `<small>${f.vol.d > 0 ? '+' : ''}${nf(f.vol.d, 1)} за добу</small>`}` : '—')],
        ['Найближче згоряння', f => exp(f.book && f.book.next)],
        ['Найбільше за 35 днів', f => exp(f.book && f.book.big)],
        ['Путів на 1 кол', f => (f.book && f.book.pc !== null ? `<b>${nf(f.book.pc, 2)}</b>` : '—')],
    ];

    function draw() {
        const list = O.COINS.map(coin => ({ coin, f: st.by[coin].f })), now = Date.now();
        if (list.every(x => !x.f.book && !x.f.vol)) { $('opBody').innerHTML = '<p class="lv-note lv-warn">Deribit не відповів. Сторінка спробує ще раз за кілька хвилин.</p>'; return; }
        const hot = list.filter(x => O.soon(x.f.book, now));
        $('opBody').innerHTML = hot.map(x => `<p class="bw-why">${x.coin}: ${when(x.f.book.big.at)} згорає ${nf(x.f.book.big.part * 100, 0)} % усіх опціонів. Близько цього часу ціна може смикатися.</p>`).join('')
            + `<table class="cw-funds op-table"><thead><tr><th scope="col"><span class="op-sr">Показник</span></th>${list.map(x => `<th scope="col">${x.coin}</th>`).join('')}</tr></thead>
<tbody>${ROWS.map(([name, cell]) => `<tr><th scope="row">${name}</th>${list.map(x => `<td>${cell(x.f)}</td>`).join('')}</tr>`).join('')}</tbody></table>`;
    }

    async function fetchJson(url) {
        const r = await fetch(url, { signal: AbortSignal.timeout(TIMEOUT_MS), credentials: 'omit', referrerPolicy: 'no-referrer' });
        if (!r.ok) throw new Error('HTTP ' + r.status);
        return r.json();
    }

    async function refresh() {
        const now = Date.now(), due = O.COINS.filter(c => !st.by[c] || now >= st.by[c].next);
        if (!st.near || st.busy || !due.length || $('opRoot').hidden) return;
        st.busy = true;
        try {
            await Promise.all(due.map(async c => { const f = await O.load(fetchJson, c, now); st.by[c] = { f, next: now + (f.book && f.vol ? EVERY_MS : RETRY_MS) }; }));
            if (!$('opRoot').hidden) draw();
        } finally { st.busy = false; }
    }

    window.optPanel = {
        sync: () => { $('opRoot').hidden = false; return refresh(); },
        hide: () => { if ($('opRoot')) $('opRoot').hidden = true; },
    };
    window.addEventListener('DOMContentLoaded', () => {
        if ($('opRoot')) new IntersectionObserver(es => { st.near = es[es.length - 1].isIntersecting; refresh(); }, { rootMargin: '400px' }).observe($('opRoot'));
    });
})();
