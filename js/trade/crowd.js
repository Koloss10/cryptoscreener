// Розділ «Натовп і великі» вкладки «Бот»: де стоять акаунти Bybit і топ-трейдери Binance на монетах бота та звіт CFTC (BTC, ETH).
// Лише показує. Натовп і великих читає сама сторінка (публічні дані без ключів), звіт CFTC — з бази: його бере сервер бота.
// Логіка — crowd-core.js. Викликає bot-watch.js: window.crowdPanel.sync(client, coins), hide().
(function () {
    'use strict';

    const C = window.CrowdCore, R = window.BotResultsCore;
    const $ = id => document.getElementById(id);
    const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, ch => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]));
    const EVERY_MS = 5 * 60e3, TIMEOUT_MS = 10e3;
    const st = { key: '', at: 0, busy: false };
    const nf = v => String(v).replace('.', ',').replace('-', '−');
    const signed = v => (v > 0 ? '+' : '') + nf(v);
    const int = v => Math.round(v).toLocaleString('uk-UA').replace('-', '−');

    const bar = (name, f) => `<div class="cw-line"><span>${name}</span>${f ? `<i class="cw-bar" aria-hidden="true"><u style="--n:${(f.v / 100).toFixed(3)}"></u></i><b>${nf(f.v)} %</b><em>${f.d === null ? '' : `${signed(f.d)} за 4 год`}</em>` : '<small>немає даних</small>'}</div>`;
    const coin = ({ sym, f }) => `<li class="bw-row"><div class="bw-top"><b>${esc(R.base(sym))}</b>${C.apart(f) ? '<strong class="cw-apart">у різні боки</strong>' : ''}</div>${bar('Натовп', f.crowd)}${bar('Великі', f.top)}</li>`;

    function fundsHtml(list) {
        if (!list || !list.length) return '<p class="lv-note">Звіту CFTC ще немає: сервер забирає його раз на кілька годин.</p>';
        return list.map(x => `<table class="cw-funds"><caption>${esc(x.coin)}, звіт за ${esc(x.date.split('-').reverse().join('.'))}</caption>
<thead><tr><th scope="col">Хто</th><th scope="col">Long</th><th scope="col">Short</th><th scope="col">Зміна</th></tr></thead>
<tbody>${x.g.map(q => `<tr><th scope="row">${esc(C.FUND_NAMES[q.k] || q.k)}</th><td${q.l > q.s ? ' class="on"' : ''}>${int(q.l)}</td><td${q.s > q.l ? ' class="on"' : ''}>${int(q.s)}</td><td>${q.d === null ? '—' : (q.d > 0 ? '+' : '') + int(q.d)}</td></tr>`).join('')}</tbody></table>`).join('');
    }

    async function fetchJson(url) {
        const r = await fetch(url, { signal: AbortSignal.timeout(TIMEOUT_MS), credentials: 'omit', referrerPolicy: 'no-referrer' });
        if (!r.ok) throw new Error('HTTP ' + r.status);
        return r.json();
    }

    async function funds(c) {
        const r = await c.from('market_facts').select('data').eq('key', 'cot').limit(1);
        if (r.error) throw new Error(r.error.message);
        return r.data && r.data[0] && r.data[0].data ? r.data[0].data.list : [];
    }

    async function sync(c, syms) {
        const key = syms.join(), now = Date.now();
        $('cwRoot').hidden = false;
        if (st.busy || (st.key === key && now - st.at < EVERY_MS)) return;
        st.busy = true;
        try {
            const [rows, rep] = await Promise.all([
                Promise.all(syms.map(async sym => ({ sym, f: await C.load(fetchJson, sym, now) }))),
                funds(c).then(list => ({ list }), e => ({ err: e.message })),
            ]);
            if ($('cwRoot').hidden) return;
            $('cwCoins').innerHTML = rows.map(coin).join('') || '<li class="lv-empty">Бот зараз не має монет: виберіть їх у налаштуваннях або на картці стратегії.</li>';
            $('cwFunds').innerHTML = rep.err ? `<p class="lv-note lv-warn">Не вдалося прочитати звіт CFTC: ${esc(rep.err)}</p>` : fundsHtml(rep.list);
            Object.assign(st, { key, at: now });
        } finally { st.busy = false; }
    }

    window.crowdPanel = {
        sync,
        hide: () => { Object.assign(st, { key: '', at: 0 }); if ($('cwRoot')) { $('cwRoot').hidden = true; $('cwCoins').innerHTML = ''; $('cwFunds').innerHTML = ''; } },
    };
})();
