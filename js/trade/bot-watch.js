// Розділ «Що робить бот» вкладки «Бот»: три вкладки — «Сторожить», «Сетапи», «Пропуски». Лише читає (RLS), нічого не торгує.
// Логіка — bot-watch-core.js. Викликає bot.js: window.botWatch.load(client, номер бота) після входу з 2FA, hide() — без нього.
(function () {
    'use strict';

    const W = window.BotWatchCore, R = window.BotResultsCore;
    const $ = id => document.getElementById(id);
    const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, ch => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]));
    const TABS = ['now', 'all', 'miss'], STEP = 15, DAYS = 7, MAX = 1000, EVERY_MS = 60e3;
    const st = { c: null, id: null, row: null, rows: null, tab: 'now', show: STEP, err: '' };
    const time = v => new Date(v).toLocaleString('uk-UA', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' });
    const empty = t => `<li class="lv-empty">${esc(t)}</li>`;

    function nowHtml() {
        const why = W.why(st.row && st.row.watch, !!(st.row && st.row.enabled), Date.now()), list = st.row && st.row.enabled ? W.items(st.row.watch) : [];
        return (why ? `<p class="bw-why">${esc(why)}</p>` : '') + `<ul class="bw-list">${list.slice(0, st.show).map(x => `<li class="bw-row"><div class="bw-top"><b>${esc(x.title || x.name)}</b>${x.title ? `<span>${esc(x.name)}</span>` : ''}</div>
<p>${esc(x.text)}${x.block ? `<em>${esc(x.block)}</em>` : ''}</p>${x.near === null ? '' : `<span class="bw-near" aria-hidden="true"><i style="--n:${x.near.toFixed(3)}"></i></span>`}</li>`).join('')
            || (why ? '' : empty('Жодна стратегія не торгує. Увімкніть «Торгувати на Bybit Demo» на картці стратегії нижче.'))}</ul>` + more(list.length);
    }

    // Де були натовп і великі в мить сигналу (0…100 % у Long)
    const pc = v => String(+(+v).toFixed(1)).replace('.', ',') + ' %', has = v => v !== null && v !== undefined;
    const crowdTxt = x => (has(x.crowd) ? ` · натовп ${pc(x.crowd)} у Long` : '') + (has(x.top) ? ` · великі ${pc(x.top)}${has(x.crowd) ? '' : ' у Long'}` : '');

    const setup = x => {
        const ok = x.outcome === 'entered', side = x.side === 'long' ? 'LONG ↑' : x.side === 'short' ? 'SHORT ↓' : '';
        return `<li class="bw-row"><div class="bw-top"><b>${esc(R.base(x.symbol))}</b><span class="br-side">${side}</span><strong class="${ok ? 'on' : ''}">${ok ? 'увійшов' : 'пропустив'}</strong></div>
<p class="br-meta">${esc(R.nameOf(x.strategy))} · ${esc(time(x.created_at))}${x.price ? ` · ціна ${esc(R.price(x.price))}` : ''}${x.level ? ` · рівень ${esc(R.price(x.level))}` : ''}${crowdTxt(x)}</p>
${ok ? '' : `<p>${esc(W.reasonOf(x.reason))}${x.note && !['slots', 'one', 'busy'].includes(x.reason) ? `<small>${esc(x.note)}</small>` : ''}</p>`}</li>`;
    };
    const more = n => (n > st.show ? `<button type="button" class="lv-btn" data-more>Показати ще (${n - st.show})</button>` : '');
    const listHtml = (rows, none) => `<ul class="bw-list">${rows.slice(0, st.show).map(setup).join('') || empty(none)}</ul>` + more(rows.length);

    function allHtml() {
        const n = st.rows.length, ok = st.rows.filter(x => x.outcome === 'entered').length;
        return (n ? `<p class="bw-sum"><b>${n}</b> ${R.plural(n, 'сигнал', 'сигнали', 'сигналів')} за 7 днів, увійшов у ${ok}</p>` : '') + listHtml(st.rows, 'Сигналів ще не було. Облік почався 23 грудня, раніших сигналів бот не записував.');
    }

    function missHtml() {
        const s = W.skips(st.rows), max = s.groups.length ? s.groups[0].n : 1;
        if (!s.list.length) return listHtml([], 'Пропусків ще не було.');
        return `<p class="bw-sum">Найчастіше: <b>${esc(s.groups[0].text)}</b></p>${s.hint ? `<p class="lv-note">${esc(s.hint)}</p>` : ''}
<ul class="bw-bars" aria-label="Причини пропусків">${s.groups.map(g => `<li><span>${esc(g.text)}</span><i aria-hidden="true"><u style="--n:${(g.n / max).toFixed(3)}"></u></i><b>${g.n}</b></li>`).join('')}</ul>` + listHtml(s.list, '');
    }

    function draw() {
        for (const t of TABS) { const b = $('bwT_' + t), on = t === st.tab; b.setAttribute('aria-selected', String(on)); b.tabIndex = on ? 0 : -1; }
        $('bwErr').textContent = st.err; $('bwErr').hidden = !st.err;
        $('bwBody').setAttribute('aria-labelledby', 'bwT_' + st.tab);
        if (st.rows) $('bwBody').innerHTML = { now: nowHtml, all: allHtml, miss: missHtml }[st.tab]();
    }

    async function read() {
        const { c, id } = st; if (!c) return;
        const mine = q => (id ? q.eq('bot_id', id) : q);
        try {
            const [a, b] = await Promise.all([
                mine(c.from('bot_settings').select('enabled,watch,symbols:settings->symbols')).limit(1),
                mine(c.from('bot_setups').select('id,strategy,symbol,side,price,level,outcome,reason,note,created_at,crowd,top')).gte('created_at', new Date(Date.now() - DAYS * 864e5).toISOString())
                    .order('created_at', { ascending: false }).limit(MAX),
            ]);
            if (a.error || b.error) throw new Error((a.error || b.error).message);
            if (st.c !== c || st.id !== id) return;
            Object.assign(st, { row: (a.data && a.data[0]) || null, rows: b.data || [], err: '' });
            if (window.optPanel) window.optPanel.sync();
            if (window.crowdPanel) window.crowdPanel.sync(c, window.CrowdCore.coinsOf(st.row && st.row.enabled ? st.row.watch : null, st.row && st.row.symbols));
        } catch (e) { if (st.id !== id) return; st.err = 'Не вдалося прочитати, що робить бот: ' + (e.message || e); }
        draw();
    }

    function bind() {
        const tabs = $('bwTabs');
        const pick = t => { Object.assign(st, { tab: t, show: STEP }); draw(); };
        tabs.addEventListener('click', e => { const b = e.target.closest('[data-tab]'); if (b) pick(b.dataset.tab); });
        tabs.addEventListener('keydown', e => {
            const d = e.key === 'ArrowRight' ? 1 : e.key === 'ArrowLeft' ? -1 : 0; if (!d) return;
            e.preventDefault(); pick(TABS[(TABS.indexOf(st.tab) + d + TABS.length) % TABS.length]); $('bwT_' + st.tab).focus();
        });
        $('bwBody').addEventListener('click', e => { if (e.target.closest('[data-more]')) { st.show += STEP * 2; draw(); } });
        setInterval(() => { if (st.c && !document.hidden && $('bwRoot').offsetParent) read(); }, EVERY_MS);
    }

    window.botWatch = {
        load: (c, id) => { if (st.id !== id) { Object.assign(st, { row: null, rows: null, show: STEP }); $('bwBody').innerHTML = ''; } Object.assign(st, { c, id }); $('bwRoot').hidden = false; return read(); },
        hide: () => { Object.assign(st, { c: null, row: null, rows: null }); if ($('bwRoot')) { $('bwRoot').hidden = true; $('bwBody').innerHTML = ''; } if (window.crowdPanel) window.crowdPanel.hide(); if (window.optPanel) window.optPanel.hide(); },
    };
    window.addEventListener('DOMContentLoaded', () => { if ($('bwRoot')) bind(); });
})();
