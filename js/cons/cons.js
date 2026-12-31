// Вкладка «Конструктор»: свій робочий екран з віджетів (cons-core.js) — графік, сітка графіків, список монет,
// карта плотностей, стакан, сигнали формацій. Вибір монети в одному віджеті міняє її в усіх віджетах тієї самої групи.
// Розкладка зберігається в цьому браузері; її можна експортувати й імпортувати як JSON.
(function () {
    'use strict';

    const K = window.ConsCore;
    const STORE = 'cs_cons_v1';
    const $ = id => document.getElementById(id);
    const esc = s => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
    const OPTS = JSON.stringify({ showVol: true, dayRange: true, ema: [], levels: true, trends: false, walls: true, minTouches: 3 });
    const GROUP_NAMES = { a: 'Група A', b: 'Група B', '': 'Без групи' };
    let layout = K.normalize(null);
    const books = new Map();       // символ → { at, bids, asks, pending, failed }
    const mapItems = new Map();    // індекс слота → кола карти для кліку
    let timer = null;

    const visible = () => { const v = $('view-cons'); return !!v && !v.classList.contains('hidden') && !document.hidden; };
    const coin = s => String(s).replace(/USDT$/, '');
    function load() { try { layout = K.normalize(JSON.parse(localStorage.getItem(STORE) || 'null')); } catch (e) { layout = K.normalize(null); } }
    function save() { try { localStorage.setItem(STORE, K.exportJson(layout)); } catch (e) { /* приватний режим */ } }
    const rows = () => (window.liveFeed ? window.liveFeed.getRows() : []);

    function card(vk, sym, tf, bars) {
        return `<article class="ch-card cn-card" data-sym="${esc(sym)}" data-tf="${esc(tf)}" data-vk="${esc(vk)}" data-bars="${bars}" data-opts='${OPTS}'>
  <canvas class="ch-canvas" role="img" aria-label="Графік ${esc(coin(sym))} ${esc(tf)}"></canvas></article>`;
    }

    function slotHtml(s, i) {
        const [cw, rh] = K.PRESETS[layout.preset].slots[i];
        const sel = (cls, opts, cur) => `<select class="${cls}" data-i="${i}">${Object.entries(opts).map(([k, v]) => `<option value="${esc(k)}"${k === cur ? ' selected' : ''}>${esc(v)}</option>`).join('')}</select>`;
        const tfs = Object.fromEntries(K.TFS.map(t => [t, t]));
        const head = `<header class="cn-head">${sel('cn-w', K.WIDGETS, s.w)}${sel('cn-g', GROUP_NAMES, s.group)}
${s.w === 'chart' || s.w === 'grid' ? sel('cn-tf', tfs, s.tf) : ''}${s.w === 'chart' || s.w === 'book' ? `<b class="cn-sym">${esc(coin(s.sym))}</b>` : ''}
<span class="cn-dot cn-${s.group || 'none'}" title="${esc(GROUP_NAMES[s.group])}"></span></header>`;
        let body = '';
        if (s.w === 'chart') body = card(`cn|${i}|${s.sym}|${s.tf}`, s.sym, s.tf, 150);
        else if (s.w === 'grid') body = `<div class="cn-mini">${[0, 1, 2, 3].map(k => card(`cng|${i}|${k}|${s.tf}`, 'BTCUSDT', s.tf, 60)).join('')}</div>`;
        else if (s.w === 'map') body = '<canvas class="cn-map" aria-label="Карта плотностей: клік по колу вибирає монету"></canvas>';
        else body = '<div class="cn-scroll"></div>';
        return `<section class="cn-slot" data-i="${i}" style="grid-column: span ${cw}; grid-row: span ${rh}">${head}<div class="cn-body">${body}</div></section>`;
    }

    function build() {
        const p = K.PRESETS[layout.preset];
        const grid = $('cnGrid');
        grid.style.gridTemplateColumns = `repeat(${p.cols}, minmax(0, 1fr))`;
        grid.style.gridTemplateRows = `repeat(${p.rows}, minmax(240px, 1fr))`;
        grid.innerHTML = layout.slots.map(slotHtml).join('');
        $('cnPreset').value = layout.preset;
        refresh();
    }

    const top = n => rows().filter(r => r.spike !== null && r.spike !== undefined).sort((a, b) => b.spike - a.spike).slice(0, n);
    function listHtml(i) {
        const list = rows().slice().sort((a, b) => (b.vol24 || 0) - (a.vol24 || 0)).slice(0, 30);
        if (!list.length) return '<p class="lv-empty">Чекаю дані скрінера…</p>';
        const pc = v => (typeof v === 'number' ? `<span class="${v >= 0 ? 'lv-up' : 'lv-dn'}">${v >= 0 ? '+' : ''}${v.toFixed(2)}%</span>` : '—');
        return `<table class="lv-table cn-t"><thead><tr><th>Монета</th><th>Ціна</th><th>15 хв</th><th>24 год</th></tr></thead><tbody>${list.map(r =>
            `<tr data-pick="${esc(r.symbol)}" data-i="${i}" tabindex="0"><td>${esc(coin(r.symbol))}</td><td>${esc(window.fmt ? window.fmt(r.price) : r.price)}</td><td>${pc(r.chg15)}</td><td>${pc(r.chg24)}</td></tr>`).join('')}</tbody></table>`;
    }
    function signalsHtml(i) {
        const names = window.Formations ? window.Formations.NAMES : {};
        const list = (window.formationSignals ? window.formationSignals() : []).slice(-20).reverse();
        if (!list.length) return '<p class="lv-empty">Формацій ще немає: детектор працює, поки сторінка відкрита.</p>';
        return `<table class="lv-table cn-t"><tbody>${list.map(s => `<tr data-pick="${esc(s.symbol)}" data-i="${i}" tabindex="0"><td>${esc(new Date(s.time).toLocaleTimeString('uk-UA', { hour: '2-digit', minute: '2-digit' }))}</td>
<td>${esc(coin(s.symbol))}</td><td>${esc(names[s.type] || s.type)}</td><td class="${s.side === 'long' ? 'lv-up' : 'lv-dn'}">${s.side === 'long' ? '▲' : '▼'}</td></tr>`).join('')}</tbody></table>`;
    }

    async function fetchBook(sym) {
        const e = books.get(sym) || {};
        if (e.pending || (e.at && Date.now() - e.at < 3000)) return;
        books.set(sym, { ...e, pending: true });
        const src = window.liveFeed && window.liveFeed.source ? window.liveFeed.source() : 'binance';
        const get = async which => {
            const url = which === 'bybit' ? `https://api.bybit.com/v5/market/orderbook?category=linear&symbol=${sym}&limit=25` : `https://fapi.binance.com/fapi/v1/depth?symbol=${sym}&limit=20`;
            const r = await fetch(url); if (!r.ok) throw new Error('HTTP ' + r.status);
            const j = await r.json();
            const b = which === 'bybit' ? (j && j.retCode === 0 && j.result ? { bids: j.result.b, asks: j.result.a } : null) : j;
            const parsed = window.Density.parseBook(b);
            if (!parsed) throw new Error('порожньо');
            return parsed;
        };
        let book = null;
        try { book = await get(src); } catch (err) { try { book = await get(src === 'bybit' ? 'binance' : 'bybit'); } catch (err2) { book = null; } }
        books.set(sym, { at: Date.now(), bids: book ? book.bids.slice(0, 10) : [], asks: book ? book.asks.slice(0, 10) : [], failed: !book, pending: false });
        if (visible()) refresh();
    }
    function bookHtml(sym) {
        const b = books.get(sym);
        fetchBook(sym);
        if (!b || (!b.bids && !b.failed)) return '<p class="lv-empty">Завантажую стакан…</p>';
        if (b.failed) return '<p class="lv-empty">Стакан недоступний: біржа не відповіла.</p>';
        const max = Math.max(1, ...[...b.bids, ...b.asks].map(([p, q]) => p * q));
        const line = ([p, q], side) => `<div class="cn-lv cn-${side}"><i style="width:${Math.round((p * q / max) * 100)}%"></i><span>${esc(window.fmt ? window.fmt(p) : p)}</span><span>${esc(window.fmtK ? '$' + window.fmtK(p * q) : Math.round(p * q))}</span></div>`;
        const mid = b.bids[0] && b.asks[0] ? (b.bids[0][0] + b.asks[0][0]) / 2 : null;
        return `<div class="cn-book">${b.asks.slice().reverse().map(l => line(l, 'ask')).join('')}<div class="cn-mid">${mid ? esc(window.fmt ? window.fmt(mid) : mid) : '—'}</div>${b.bids.map(l => line(l, 'bid')).join('')}</div>`;
    }

    function drawMap(i, cv) {
        const dpr = window.devicePixelRatio || 1, w = Math.max(10, cv.clientWidth), h = Math.max(10, cv.clientHeight);
        if (cv.width !== Math.round(w * dpr) || cv.height !== Math.round(h * dpr)) { cv.width = Math.round(w * dpr); cv.height = Math.round(h * dpr); }
        const ctx = cv.getContext && cv.getContext('2d'); if (!ctx) return;
        ctx.setTransform(dpr, 0, 0, dpr, 0, 0); ctx.clearRect(0, 0, w, h);
        const css = getComputedStyle(document.documentElement);
        const upC = css.getPropertyValue('--up').trim() || '#34D399', dnC = css.getPropertyValue('--dn').trim() || '#FB7185', muC = css.getPropertyValue('--mu').trim() || '#8A93A6';
        const walls = (window.densFeed ? window.densFeed.getAll() : []).filter(w => !(window.scopeBlacklist && window.scopeBlacklist.has(w.symbol)));
        const L = window.DensMap.layout(walls, w, h, 3);
        mapItems.set(i, L.items);
        ctx.strokeStyle = muC; ctx.fillStyle = muC; ctx.font = '10px "IBM Plex Sans", sans-serif'; ctx.textAlign = 'center'; ctx.globalAlpha = 0.5;
        for (const ring of L.rings) { ctx.beginPath(); ctx.arc(L.cx, L.cy, ring.r, 0, Math.PI * 2); ctx.stroke(); }
        ctx.globalAlpha = 1;
        if (!L.items.length) ctx.fillText('Збираю книги ордерів…', L.cx, L.cy);
        for (const it of L.items) {
            const col = it.wall.side === 'bid' ? upC : dnC;
            ctx.globalAlpha = 0.35; ctx.fillStyle = col; ctx.beginPath(); ctx.arc(it.x, it.y, it.r, 0, Math.PI * 2); ctx.fill();
            ctx.globalAlpha = 1; ctx.strokeStyle = col; ctx.stroke();
            if (it.r >= 9) { ctx.fillStyle = '#E6EAF2'; ctx.fillText(coin(it.wall.symbol), it.x, it.y + 3); }
        }
    }

    // Оновлення вмісту без перебудови розкладки
    function refresh() {
        if (!visible()) return;
        const sigs = window.formationSignals ? window.formationSignals() : [];
        $('cnGrid').querySelectorAll('.cn-slot').forEach(el => {
            const i = +el.dataset.i, s = layout.slots[i], body = el.querySelector('.cn-body');
            if (s.w === 'chart') body.querySelectorAll('.ch-card').forEach(c => window.ScopeCharts && window.ScopeCharts.draw(c));
            else if (s.w === 'grid') {
                const t = top(4);
                body.querySelectorAll('.ch-card').forEach((c, k) => {
                    const sym = t[k] ? t[k].symbol : null;
                    c.hidden = !sym;
                    if (!sym) return;
                    if (c.dataset.sym !== sym) { c.dataset.sym = sym; c.dataset.vk = `cng|${i}|${sym}|${s.tf}`; }
                    if (window.ScopeCharts) window.ScopeCharts.draw(c);
                });
            } else if (s.w === 'map') drawMap(i, body.querySelector('canvas'));
            else {
                const box = body.querySelector('.cn-scroll');
                const html = s.w === 'list' ? listHtml(i) : s.w === 'book' ? bookHtml(s.sym) : signalsHtml(i, sigs);
                if (box.dataset.h !== html) { box.dataset.h = html; box.innerHTML = html; }
            }
        });
    }

    function setLayout(next, rebuild = true) { layout = next; save(); if (rebuild) build(); }
    function pick(i, sym) { setLayout(K.pick(layout, i, sym)); }

    function bind() {
        $('cnPreset').innerHTML = Object.entries(K.PRESETS).map(([k, p]) => `<option value="${k}">${esc(p.name)}</option>`).join('');
        $('cnPreset').addEventListener('change', e => setLayout(K.setPreset(layout, e.target.value)));
        const grid = $('cnGrid');
        grid.addEventListener('change', e => {
            const i = +e.target.dataset.i;
            if (e.target.classList.contains('cn-w')) setLayout(K.setSlot(layout, i, { w: e.target.value }));
            if (e.target.classList.contains('cn-g')) setLayout(K.setSlot(layout, i, { group: e.target.value }));
            if (e.target.classList.contains('cn-tf')) setLayout(K.setSlot(layout, i, { tf: e.target.value }));
        });
        grid.addEventListener('click', e => {
            const row = e.target.closest('[data-pick]');
            if (row) return pick(+row.dataset.i, row.dataset.pick);
            const mapCv = e.target.closest('.cn-map');
            if (mapCv && window.DensMap) {
                const i = +mapCv.closest('.cn-slot').dataset.i, r = mapCv.getBoundingClientRect();
                const it = window.DensMap.hit(mapItems.get(i) || [], e.clientX - r.left, e.clientY - r.top);
                if (it) pick(i, it.wall.symbol);
                return;
            }
            const mini = e.target.closest('.cn-mini .ch-card');
            if (mini && e.detail === 1 && e.altKey) pick(+mini.closest('.cn-slot').dataset.i, mini.dataset.sym);
        });
        grid.addEventListener('dblclick', e => {
            const mini = e.target.closest('.cn-mini .ch-card');
            if (mini) pick(+mini.closest('.cn-slot').dataset.i, mini.dataset.sym);
        });
        grid.addEventListener('keydown', e => { if (e.key === 'Enter') { const row = e.target.closest('[data-pick]'); if (row) pick(+row.dataset.i, row.dataset.pick); } });
        if (window.ScopeCharts) window.ScopeCharts.bindGestures(grid);
        $('cnExport').addEventListener('click', () => { $('cnJson').value = K.exportJson(layout); $('cnJson').select(); $('cnMsg').textContent = 'Розкладку скопійовано в поле нижче: збережіть цей текст.'; });
        $('cnImport').addEventListener('click', () => {
            const next = K.importJson($('cnJson').value);
            if (!next) { $('cnMsg').textContent = 'Це не розкладка Scope: вставте текст, отриманий кнопкою «Експорт».'; return; }
            setLayout(next); $('cnMsg').textContent = 'Розкладку застосовано.';
        });
        $('cnReset').addEventListener('click', () => { setLayout(K.normalize(null)); $('cnMsg').textContent = 'Повернуто типову розкладку.'; });
        window.addEventListener('scope:rows', () => refresh());
        timer = setInterval(refresh, 2000);
    }

    window.renderCons = () => build();
    window.addEventListener('DOMContentLoaded', () => { if ($('view-cons') && K) { load(); bind(); } });
})();
