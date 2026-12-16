// Вкладка «Монети»: великий графік вибраної монети (той самий інтерактивний графік, що й у сітці «Графіків»:
// масштаб, прокрутка, хрестик) і поруч список монет потоку з метриками й підсвіткою за порогами.
// Пробіл / ↓ — наступна монета, ↑ — попередня, Alt+1…6 — таймфрейм. Режим «4 графіки» — 1m, 5m, 15m, 4h однієї монети.
// Під графіком — відкритий інтерес з біржі (Binance Futures, при збої — Bybit). Логіка — coins-core.js.
(function () {
    'use strict';

    const K = window.CoinsCore;
    const STORE_KEY = 'okavo_scope_coins_v1';
    const OI_TTL = 60e3;
    let st = load();
    let rows = [];
    let listed = [];                 // монети в поточному порядку списку
    const oi = new Map();            // «джерело|монета|tf» → { at, points, pending, failed }

    const $ = id => document.getElementById(id);
    const esc = s => String(s).replace(/[&<>"']/g, ch => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]));
    const visible = () => { const v = $('view-coins'); return v && !v.classList.contains('hidden'); };
    function load() { try { return K.normalizeState(JSON.parse(localStorage.getItem(STORE_KEY) || 'null')); } catch (e) { return K.normalizeState(null); } }
    function save() { try { localStorage.setItem(STORE_KEY, JSON.stringify(st)); } catch (e) { /* приватний режим */ } }

    const price = v => v === null || v === undefined ? '—' : (window.fmt ? window.fmt(v) : String(v));
    const pct = v => v === null || v === undefined ? '—' : (v >= 0 ? '+' : '') + v.toFixed(2) + '%';
    const usd = v => {
        if (v === null || v === undefined) return '—';
        const a = Math.abs(v);
        return '$' + (a >= 1e9 ? (v / 1e9).toFixed(2) + 'B' : a >= 1e6 ? (v / 1e6).toFixed(1) + 'M' : a >= 1e3 ? (v / 1e3).toFixed(0) + 'K' : v.toFixed(0));
    };
    const count = v => v === null || v === undefined ? '—' : v >= 1e6 ? (v / 1e6).toFixed(1) + 'M' : v >= 1e3 ? (v / 1e3).toFixed(1) + 'K' : String(v);
    function cell(r, col) {
        const v = r[col.key];
        switch (col.fmt) {
            case 'price': return price(v);
            case 'pct': return pct(v);
            case 'usd': return usd(v);
            case 'natr': return v === null || v === undefined ? '—' : v.toFixed(2) + '%';
            case 'x': return v === null || v === undefined ? '—' : '×' + v.toFixed(1);
            case 'count': return count(v);
            case 'corr': return v === null || v === undefined ? '—' : Math.round(v) + '%';
            case 'fund': return v === null || v === undefined ? '—' : (v * 100).toFixed(4) + '%';
            default: return String(v);
        }
    }
    const tone = (r, col) => col.fmt === 'pct' && typeof r[col.key] === 'number' ? (r[col.key] >= 0 ? 'lv-up' : 'lv-dn') : '';

    // ---------- графіки ----------
    const OPTS = JSON.stringify({ showVol: true, dayRange: true, ema: [], levels: true, trends: true, walls: true, minTouches: 3 });
    function cardHtml(tf, big) {
        return `<article class="ch-card co-card" data-sym="${esc(st.sym)}" data-tf="${tf}" data-vk="coins|${tf}${big ? '' : '|q'}" data-bars="${big ? 200 : 120}" data-opts='${OPTS}'>
  ${big ? '' : `<header class="ch-head"><span class="lv-mu">${tf}</span></header>`}
  <canvas class="ch-canvas${big ? ' co-big' : ''}" role="img" aria-label="Графік ${esc(st.sym.replace(/USDT$/, ''))} ${tf}: колесо або щипок — масштаб, перетягування — прокрутка, подвійний клік — до останніх свічок"></canvas>
</article>`;
    }
    function renderCharts() {
        const box = $('coCharts');
        const want = st.quad ? K.QUAD.map(tf => `${st.sym}|${tf}`).join() : `${st.sym}|${st.tf}`;
        if (box.dataset.k !== want) {
            box.dataset.k = want;
            box.classList.toggle('co-quad', st.quad);
            box.innerHTML = st.quad ? K.QUAD.map(tf => cardHtml(tf, false)).join('') : cardHtml(st.tf, true);
        }
        if (window.ScopeCharts) box.querySelectorAll('.ch-card').forEach(c => window.ScopeCharts.draw(c));
    }

    // ---------- шапка монети ----------
    function renderHead() {
        const r = rows.find(x => x.symbol === st.sym);
        $('coSym').textContent = st.sym.replace(/USDT$/, '') + '/USDT';
        $('coTf').innerHTML = K.TFS.map((t, i) => `<button type="button" class="ch-chip${!st.quad && t === st.tf ? ' ch-on' : ''}" data-tf="${t}" aria-pressed="${!st.quad && t === st.tf}" title="Alt+${i + 1}">${t}</button>`).join('')
            + `<button type="button" class="ch-chip${st.quad ? ' ch-on' : ''}" data-quad aria-pressed="${st.quad}" title="1m, 5m, 15m і 4h однієї монети">4 графіки</button>`;
        const items = r ? [
            ['Ціна', price(r.price)], ['5хв', pct(r.chg5)], ['1г', pct(r.chg60)], ['24г', pct(r.chg24)],
            ['Обсяг 24г', usd(r.vol24)], ['NATR 5m', r.natr5 === null ? '—' : r.natr5.toFixed(2) + '%'],
            ['Угоди 1г', count(r.trades1h)], ['Кор BTC', r.corrBtc === null || r.corrBtc === undefined ? '—' : Math.round(r.corrBtc) + '%'],
            ['Фандинг', r.funding === null ? '—' : (r.funding * 100).toFixed(4) + '%'],
            ['Макс 24г', price(r.high24)], ['Мін 24г', price(r.low24)]
        ] : [];
        $('coStats').innerHTML = items.map(([k, v]) => `<div><dt>${k}</dt><dd>${esc(v)}</dd></div>`).join('') || '<p class="lv-mu">Чекаю дані з біржі…</p>';
    }

    // ---------- відкритий інтерес ----------
    const feedSource = () => (window.liveFeed && window.liveFeed.source ? window.liveFeed.source() : 'binance');
    async function fetchOi(source, sym, tf, priceNow) {
        const url = K.oiUrl(source, sym, tf);
        if (!url) return [];
        const ctl = typeof AbortController !== 'undefined' ? new AbortController() : null;
        const t = ctl ? setTimeout(() => ctl.abort(), 8000) : null;
        try {
            const r = await fetch(url, ctl ? { signal: ctl.signal } : undefined);
            if (!r.ok) throw new Error('HTTP ' + r.status);
            const pts = K.parseOi(source, await r.json(), priceNow);
            if (!pts.length) throw new Error('порожньо');
            return pts;
        } finally { if (t) clearTimeout(t); }
    }
    function oiPoints() {
        const tf = st.quad ? '15m' : st.tf, src = feedSource(), key = `${src}|${st.sym}|${tf}`;
        const e = oi.get(key);
        if (!(e && (e.pending || Date.now() - e.at < OI_TTL))) {
            const r = rows.find(x => x.symbol === st.sym);
            const entry = { at: e ? e.at : 0, points: e ? e.points : null, pending: true, failed: false };
            oi.set(key, entry);
            fetchOi(src, st.sym, tf, r && r.price)
                .catch(() => (src === 'binance' ? fetchOi('bybit', st.sym, tf, r && r.price) : Promise.reject(new Error('недоступно'))))
                .then(p => { entry.points = p; entry.failed = false; })
                .catch(() => { entry.failed = true; })
                .finally(() => { entry.pending = false; entry.at = Date.now(); if (visible()) drawOi(); });
        }
        return e ? { points: e.points, failed: e.failed } : { points: null, failed: false };
    }
    function drawOi() {
        const wrap = $('coOiWrap');
        wrap.hidden = !st.showOi;
        if (!st.showOi) return;
        const { points, failed } = oiPoints();
        const cv = $('coOi');
        const dpr = window.devicePixelRatio || 1, w = Math.max(10, cv.clientWidth), h = Math.max(10, cv.clientHeight);
        if (cv.width !== Math.round(w * dpr) || cv.height !== Math.round(h * dpr)) { cv.width = Math.round(w * dpr); cv.height = Math.round(h * dpr); }
        const ctx = cv.getContext && cv.getContext('2d');
        if (!ctx) return;
        ctx.setTransform(dpr, 0, 0, dpr, 0, 0); ctx.clearRect(0, 0, w, h);
        const css = getComputedStyle(document.documentElement);
        const muC = css.getPropertyValue('--mu').trim() || '#8A93A6', acC = css.getPropertyValue('--ac2').trim() || '#8B5CF6';
        ctx.font = '11px Inter, sans-serif'; ctx.fillStyle = muC; ctx.textAlign = 'left';
        if (!points || !points.length) {
            ctx.fillText(points === null && !failed ? 'Завантажую відкритий інтерес…' : 'Відкритий інтерес недоступний', 8, h / 2);
            $('coOiInfo').textContent = '';
            return;
        }
        let min = Infinity, max = -Infinity;
        for (const p of points) { min = Math.min(min, p.value); max = Math.max(max, p.value); }
        const span = max - min || 1, padT = 6, padB = 6, plotW = w - 58;
        const x = i => points.length === 1 ? plotW / 2 : i / (points.length - 1) * plotW;
        const y = v => padT + (max - v) / span * (h - padT - padB);
        ctx.beginPath();
        points.forEach((p, i) => (i ? ctx.lineTo(x(i), y(p.value)) : ctx.moveTo(x(i), y(p.value))));
        ctx.strokeStyle = acC; ctx.lineWidth = 1.5; ctx.stroke();
        ctx.lineTo(x(points.length - 1), h); ctx.lineTo(0, h); ctx.closePath();
        ctx.globalAlpha = 0.12; ctx.fillStyle = acC; ctx.fill(); ctx.globalAlpha = 1;
        ctx.fillStyle = muC; ctx.font = '10px "JetBrains Mono", monospace';
        ctx.fillText(usd(max), plotW + 4, 12); ctx.fillText(usd(min), plotW + 4, h - 4);
        const ch = K.oiChange(points);
        $('coOiInfo').textContent = `${usd(points[points.length - 1].value)}${ch === null ? '' : ` · ${ch >= 0 ? '+' : ''}${ch.toFixed(2)}% за показаний період`}${feedSource() === 'bybit' ? ' · Bybit, приблизно' : ''}`;
    }

    // ---------- список ----------
    function renderList() {
        const sorted = K.filterList(K.sortList(rows, st.sortKey, st.sortDir), $('coSearch').value);
        listed = sorted.map(r => r.symbol);
        const arrow = k => (st.sortKey === k ? (st.sortDir === 'asc' ? ' ↑' : ' ↓') : '');
        $('coHead').innerHTML = `<tr><th scope="col"><button type="button" data-sort="symbol">Монета${arrow('symbol')}</button></th>${K.COLS.map(c => `<th scope="col"><button type="button" data-sort="${c.key}">${c.label}${arrow(c.key)}</button></th>`).join('')}</tr>`;
        $('coBody').innerHTML = sorted.map(r => `<tr data-sym="${esc(r.symbol)}" tabindex="0"${r.symbol === st.sym ? ' class="co-on" aria-selected="true"' : ''}>
  <th scope="row">${esc(r.symbol.replace(/USDT$/, ''))}</th>${K.COLS.map(c => `<td class="${tone(r, c)}${K.hot(r, c.key, st.thresholds) ? ' lv-hot' : ''}">${esc(cell(r, c))}</td>`).join('')}</tr>`).join('')
            || `<tr><td colspan="${K.COLS.length + 1}" class="lv-mu">${rows.length ? 'Жодна монета не підходить під пошук.' : 'Чекаю дані з біржі…'}</td></tr>`;
    }

    function render() {
        if (!visible()) return;
        renderHead(); renderList(); renderCharts(); drawOi();
    }

    function select(sym) {
        if (!sym || sym === st.sym) return;
        st.sym = sym; save(); render();
        const tr = $('coBody').querySelector(`tr[data-sym="${sym}"]`);
        if (tr && tr.scrollIntoView) tr.scrollIntoView({ block: 'nearest' });
    }

    function renderThresholds() {
        $('coHl').innerHTML = Object.entries(K.HIGHLIGHT).map(([k, h]) =>
            `<label>${esc(h.label)}<input type="number" min="0" step="any" inputmode="decimal" data-hl="${k}" value="${st.thresholds[k] || ''}"></label>`).join('');
    }

    function bind() {
        $('coTf').addEventListener('click', e => {
            const b = e.target.closest('button'); if (!b) return;
            if (b.hasAttribute('data-quad')) st.quad = !st.quad; else { st.tf = b.dataset.tf; st.quad = false; }
            save(); render();
        });
        $('coHead').addEventListener('click', e => {
            const b = e.target.closest('[data-sort]'); if (!b) return;
            const k = b.dataset.sort;
            if (st.sortKey === k) st.sortDir = st.sortDir === 'asc' ? 'desc' : 'asc'; else { st.sortKey = k; st.sortDir = k === 'symbol' ? 'asc' : 'desc'; }
            save(); renderList();
        });
        $('coBody').addEventListener('click', e => { const tr = e.target.closest('tr[data-sym]'); if (tr) select(tr.dataset.sym); });
        $('coBody').addEventListener('keydown', e => { if (e.key === 'Enter') { const tr = e.target.closest('tr[data-sym]'); if (tr) select(tr.dataset.sym); } });
        $('coSearch').addEventListener('input', renderList);
        $('coHl').addEventListener('input', e => {
            const k = e.target.dataset.hl; if (!k) return;
            const v = parseFloat(e.target.value);
            if (v > 0) st.thresholds[k] = v; else delete st.thresholds[k];
            save(); renderList();
        });
        $('coOiOn').checked = st.showOi;
        $('coOiOn').addEventListener('change', e => { st.showOi = e.target.checked; save(); drawOi(); });
        $('coTerm').addEventListener('click', () => { if (window.openFuturesChart) window.openFuturesChart(st.sym); });
        // клавіатура: лише коли вкладка відкрита й фокус не в полі вводу
        document.addEventListener('keydown', e => {
            if (!visible() || e.defaultPrevented) return;
            const t = e.target;
            if (t && (t.isContentEditable || /^(INPUT|SELECT|TEXTAREA|BUTTON)$/.test(t.tagName))) return;
            if (document.querySelector('dialog[open]')) return;
            const a = K.keyAction(e);
            if (!a) return;
            e.preventDefault();
            if (a.kind === 'tf') { st.tf = a.tf; st.quad = false; save(); render(); return; }
            select(K.nextSym(listed.map(symbol => ({ symbol })), st.sym, a.kind === 'next' ? 1 : -1));
        });
        if (window.ScopeCharts) window.ScopeCharts.bindGestures($('coCharts'));
        window.addEventListener('scope:rows', e => { rows = Array.isArray(e.detail) ? e.detail : []; render(); });
        let rt = null;
        window.addEventListener('resize', () => { clearTimeout(rt); rt = setTimeout(() => { if (visible()) { renderCharts(); drawOi(); } }, 150); });
    }

    function start() {
        if (!$('view-coins')) return;
        if (window.liveFeed && window.liveFeed.getRows) rows = window.liveFeed.getRows();
        renderThresholds();
        bind();
        // відкрити монету з будь-якої вкладки: «Монети» з цією монетою
        window.openCoin = sym => {
            if (/^[A-Z0-9]{2,20}USDT$/.test(sym)) { st.sym = sym; save(); }
            window.openTab('coins', $('nav-coins'));
        };
        window.coinsSymbol = () => st.sym;      // плотності опитують цю монету частіше (dens.js)
        window.renderCoins = () => { if (window.liveFeed && window.liveFeed.getRows && !rows.length) rows = window.liveFeed.getRows(); $('coCharts').dataset.k = ''; render(); };
        if (visible()) window.renderCoins();
    }

    window.addEventListener('DOMContentLoaded', start);
})();
