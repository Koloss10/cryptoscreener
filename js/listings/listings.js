// Вкладка «Лістинги»: нові ф'ючерсні монети Binance і Bybit (listings-core.js) — лічильники, графік по днях, список.
// Публічні довідники бірж, без входу й ключів; оновлюється раз на 5 хв, поки вкладка відкрита.
(function () {
    'use strict';

    const L = window.ListingsCore;
    const STORE = 'cs_listings_v1';
    const $ = id => document.getElementById(id);
    const esc = s => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
    const state = { items: [], merged: [], errors: [], loadedAt: 0, busy: false, fresh: new Set(), exchange: 'all', days: 30 };

    async function getJson(url) {
        const r = await fetch(url, { signal: AbortSignal.timeout ? AbortSignal.timeout(15000) : undefined });
        if (!r.ok) throw new Error('HTTP ' + r.status);
        return r.json();
    }

    async function load() {
        if (state.busy) return;
        state.busy = true; $('lsState').textContent = 'Завантажую…';
        const items = [], errors = [];
        try { items.push(...L.parseBinance(await getJson(L.URLS.binance))); } catch (e) { errors.push('Binance: ' + (e.message || e)); }
        try {
            let cursor = '';
            for (let page = 0; page < 5; page++) {
                const p = L.parseBybit(await getJson(L.URLS.bybit(cursor)));
                items.push(...p.items);
                if (!p.next) break;
                cursor = p.next;
            }
        } catch (e) { errors.push('Bybit: ' + (e.message || e)); }
        state.busy = false;
        state.errors = errors;
        if (!items.length) { render(); return; }
        state.items = items; state.merged = L.merge(items); state.loadedAt = Date.now();
        let prev = [];
        try { prev = (JSON.parse(localStorage.getItem(STORE) || 'null') || {}).symbols || []; } catch (e) { prev = []; }
        const fresh = L.fresh(prev, state.merged);
        fresh.forEach(s => state.fresh.add(s));
        if (fresh.length && prev.length && window.beep) window.beep(880);
        try { localStorage.setItem(STORE, JSON.stringify({ symbols: state.merged.map(m => m.symbol) })); } catch (e) { /* без збереження знімка — лише без позначки «нове» */ }
        render();
    }

    function drawChart(rows) {
        const cv = $('lsChart');
        if (!cv || !cv.getContext) return;
        const dpr = window.devicePixelRatio || 1, w = cv.clientWidth || 600, h = 140;
        cv.width = w * dpr; cv.height = h * dpr;
        const g = cv.getContext('2d'); g.scale(dpr, dpr); g.clearRect(0, 0, w, h);
        const css = getComputedStyle(document.documentElement);
        const col = { binance: css.getPropertyValue('--warn').trim() || '#FBBF24', bybit: css.getPropertyValue('--ac2').trim() || '#8B5CF6', mu: css.getPropertyValue('--mu').trim() || '#8A93A6' };
        const max = Math.max(1, ...rows.map(r => r.binance + r.bybit)), bw = w / rows.length;
        rows.forEach((r, i) => {
            let y = h - 16;
            for (const ex of ['binance', 'bybit']) {
                const bh = (r[ex] / max) * (h - 30);
                g.fillStyle = col[ex]; g.fillRect(i * bw + 1, y - bh, Math.max(1, bw - 2), bh); y -= bh;
            }
        });
        g.fillStyle = col.mu; g.font = '10px "IBM Plex Sans", sans-serif';
        g.fillText(`макс ${max} за день`, 4, 11);
        const d = t => new Date(t).toLocaleDateString('uk-UA', { day: '2-digit', month: '2-digit' });
        g.fillText(d(rows[0].day), 2, h - 3);
        g.textAlign = 'right'; g.fillText(d(rows[rows.length - 1].day), w - 2, h - 3);
    }

    const age = ms => (ms < 3600e3 ? `${Math.max(1, Math.round(ms / 60000))} хв` : ms < L.DAY ? `${Math.round(ms / 3600e3)} год` : `${Math.round(ms / L.DAY)} дн`);
    const when = t => new Date(t).toLocaleString('uk-UA', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' });

    function render() {
        const view = $('view-listings');
        if (!view || view.classList.contains('hidden')) return;
        const now = Date.now();
        $('lsState').textContent = state.busy ? 'Завантажую…' : state.loadedAt ? `Оновлено ${new Date(state.loadedAt).toLocaleTimeString('uk-UA', { hour: '2-digit', minute: '2-digit' })}` : '';
        $('lsErr').textContent = state.errors.length ? 'Не відповіла: ' + state.errors.join('; ') : '';
        const c = L.counts(state.items, now);
        $('lsCounts').innerHTML = Object.entries(L.EXCHANGES).map(([k, n]) => `<tr><td><span class="ls-dot ls-${k}"></span>${n}</td><td>${c[k].d1}</td><td>${c[k].d7}</td><td>${c[k].d30}</td></tr>`).join('')
            + `<tr class="ls-total"><td>Разом</td><td>${c.binance.d1 + c.bybit.d1}</td><td>${c.binance.d7 + c.bybit.d7}</td><td>${c.binance.d30 + c.bybit.d30}</td></tr>`;
        drawChart(L.byDay(state.items.filter(i => state.exchange === 'all' || i.exchange === state.exchange), 30, now));
        const list = L.recent(state.merged, state.days, now, state.exchange);
        $('lsBody').innerHTML = list.length ? list.map(m => `<tr data-sym="${esc(m.symbol)}" tabindex="0" class="${state.fresh.has(m.symbol) ? 'ls-new' : ''}">
<td>${esc(when(m.at))}</td><td><b>${esc(m.symbol.replace(/USDT$/, ''))}</b><span class="lv-mu"> /USDT</span>${state.fresh.has(m.symbol) ? ' <span class="ls-badge">нова</span>' : ''}</td>
<td>${Object.keys(m.on).map(ex => `<span class="ls-dot ls-${ex}"></span>${esc(L.EXCHANGES[ex])}`).join(' ')}</td>
<td>${m.future ? `<span class="lv-mu">через ${esc(age(m.at - now))}</span>` : esc(age(now - m.at))}</td></tr>`).join('')
            : `<tr><td colspan="4" class="lv-empty">${state.loadedAt ? 'За цей період нових монет немає.' : 'Завантажую довідники бірж…'}</td></tr>`;
    }

    function open(sym) { if (window.openCoin) window.openCoin(sym); }

    function bind() {
        $('lsEx').addEventListener('change', e => { state.exchange = e.target.value; render(); });
        $('lsDays').addEventListener('change', e => { state.days = +e.target.value; render(); });
        $('lsReload').addEventListener('click', load);
        $('lsAlert').addEventListener('click', () => {
            window.openTab('alerts', $('nav-alerts'));
            const t = $('saType');
            if (t) { t.value = 'listing'; t.dispatchEvent(new Event('change')); const p = $('saPanel'); if (p && p.scrollIntoView) p.scrollIntoView({ block: 'start' }); }
        });
        $('lsBody').addEventListener('click', e => { const tr = e.target.closest('tr[data-sym]'); if (tr) open(tr.dataset.sym); });
        $('lsBody').addEventListener('keydown', e => { if (e.key === 'Enter') { const tr = e.target.closest('tr[data-sym]'); if (tr) open(tr.dataset.sym); } });
        setInterval(() => { const v = $('view-listings'); if (!document.hidden && v && !v.classList.contains('hidden') && Date.now() - state.loadedAt > 300000) load(); }, 30000);
    }

    window.renderListings = () => { render(); if (!state.loadedAt || Date.now() - state.loadedAt > 300000) load(); };
    window.addEventListener('DOMContentLoaded', () => { if ($('view-listings') && L) bind(); });
})();
