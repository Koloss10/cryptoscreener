// Вкладка «Графіки»: сітка власних міні-графіків монет Binance Futures, відсортованих за правилом робочого простору.
// Дані — той самий потік, що й у «Скринері» (feed.js через live.js: подія scope:rows і window.liveFeed.getCandles;
// коли Binance не відповідає — запасне джерело Bybit). Свічки 1h і 4h картка дочитує з REST тієї самої біржі.
// Логіка відбору, свічок і розкладки — у charts-core.js (чисті функції, tests/charts-core.test.js).
(function () {
    'use strict';

    const C = window.ChartsCore;
    const STORE_KEY = 'okavo_scope_charts_v1';
    let st = load();
    let rows = [];
    let shown = [];          // символи, що зараз у сітці (порядок)
    const cardTf = {};       // таймфрейм окремої картки (поверх таймфрейму простору), лише до перезавантаження
    const htf = new Map();   // «джерело|монета|tf» → { at, candles, pending, failed } — свічки 1h/4h з REST
    const HTF_TTL = { '1h': 60e3, '4h': 180e3 };

    function load() {
        try { return C.normalizeState(JSON.parse(localStorage.getItem(STORE_KEY) || 'null')); }
        catch (e) { return C.normalizeState(null); }
    }
    function save() { try { localStorage.setItem(STORE_KEY, JSON.stringify(st)); } catch (e) { /* приватний режим — без збереження */ } }
    const space = () => st.spaces[st.active];
    const $ = id => document.getElementById(id);
    const esc = s => String(s).replace(/[&<>"']/g, ch => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]));
    const visible = () => { const v = $('view-charts'); return v && !v.classList.contains('hidden'); };

    const pct = v => v === null || v === undefined ? '—' : (v >= 0 ? '+' : '') + v.toFixed(2) + '%';
    const usd = v => {
        if (v === null || v === undefined) return '—';
        const a = Math.abs(v);
        return '$' + (a >= 1e9 ? (v / 1e9).toFixed(2) + 'B' : a >= 1e6 ? (v / 1e6).toFixed(1) + 'M' : a >= 1e3 ? (v / 1e3).toFixed(0) + 'K' : v.toFixed(0));
    };
    const tone = v => v === null || v === undefined ? '' : v >= 0 ? 'lv-up' : 'lv-dn';
    const price = v => v === null || v === undefined ? '—' : (window.fmt ? window.fmt(v) : String(v));

    // ---------- панель: простори, сортування, таймфрейм, колонки, фільтри ----------
    function renderSpaces() {
        $('chSpaces').innerHTML = st.spaces.map((s, i) =>
            `<button type="button" class="ch-space${i === st.active ? ' ch-on' : ''}" data-space="${i}" aria-pressed="${i === st.active}">${esc(s.name)}</button>`).join('')
            + (st.spaces.length < C.MAX_SPACES ? '<button type="button" class="ch-space ch-add" data-space-add title="Новий робочий простір (копія поточного)" aria-label="Новий робочий простір">+</button>' : '');
    }

    function renderControls() {
        const s = space();
        $('chSort').innerHTML = Object.entries(C.SORTS).map(([k, v]) => `<option value="${k}"${k === s.sort ? ' selected' : ''}>${esc(v.label)}</option>`).join('');
        $('chTf').innerHTML = Object.keys(C.TFS).map(t => `<button type="button" class="ch-chip${t === s.tf ? ' ch-on' : ''}" data-tf="${t}" aria-pressed="${t === s.tf}">${t}</button>`).join('');
        $('chCols').innerHTML = C.COLS.map(n => `<button type="button" class="ch-chip${n === s.cols ? ' ch-on' : ''}" data-cols="${n}" aria-pressed="${n === s.cols}">${n}</button>`).join('');
        $('chLimit').innerHTML = C.LIMITS.map(n => `<option value="${n}"${n === s.limit ? ' selected' : ''}>${n}</option>`).join('');
        $('chName').value = s.name;
        $('chSearch').value = s.search;
        $('chMinVol').value = s.minVol1h ? s.minVol1h / 1e6 : '';
        $('chMinNatr').value = s.minNatr || '';
        $('chFavOnly').checked = s.favOnly;
        $('chCompact').checked = st.compact;
        $('chDel').disabled = st.spaces.length <= 1;
    }

    function setSpace(patch) {
        st.spaces[st.active] = C.normalizeSpace({ ...space(), ...patch }, st.active);
        save();
    }

    // ---------- сітка ----------
    function cardHtml(r, i) {
        const tf = cardTf[r.symbol] || space().tf;
        const fav = st.favs.includes(r.symbol);
        const base = r.symbol.replace(/USDT$/, '');
        return `<article class="ch-card" data-sym="${esc(r.symbol)}">
  <header class="ch-head">
    <span class="ch-rank">${i + 1}</span>
    <button type="button" class="ch-sym" data-open title="Відкрити в терміналі">${esc(base)}<span class="lv-mu">/USDT</span></button>
    <span class="ch-tfs" role="group" aria-label="Таймфрейм картки">${Object.keys(C.TFS).map(t => `<button type="button" class="ch-mini${t === tf ? ' ch-on' : ''}" data-ctf="${t}">${t}</button>`).join('')}</span>
    <button type="button" class="ch-bot" data-assist title="Торговий помічник: сигнал і план угоди" aria-label="Торговий помічник">🤖</button>
    <button type="button" class="ch-fav${fav ? ' ch-on' : ''}" data-fav aria-pressed="${fav}" title="${fav ? 'Прибрати з обраного' : 'В обране'}" aria-label="Обране">${fav ? '★' : '☆'}</button>
  </header>
  <dl class="ch-stats"${st.compact ? ' hidden' : ''}>
    <div><dt>Ціна</dt><dd data-m="price"></dd></div>
    <div><dt>24г</dt><dd data-m="chg24"></dd></div>
    <div><dt>1г</dt><dd data-m="chg60"></dd></div>
    <div><dt>Обсяг 24г</dt><dd data-m="vol24"></dd></div>
    <div><dt>NATR 5m</dt><dd data-m="natr5"></dd></div>
    <div><dt>Сплеск</dt><dd data-m="spike"></dd></div>
  </dl>
  <canvas class="ch-canvas" aria-label="Графік ${esc(base)}" role="img"></canvas>
</article>`;
    }

    function fillStats(card, r) {
        const set = (k, text, cls) => { const el = card.querySelector(`[data-m="${k}"]`); if (el) { el.textContent = text; el.className = cls || ''; } };
        set('price', price(r.price));
        set('chg24', pct(r.chg24), tone(r.chg24));
        set('chg60', pct(r.chg60), tone(r.chg60));
        set('vol24', usd(r.vol24));
        set('natr5', r.natr5 === null ? '—' : r.natr5.toFixed(2) + '%');
        set('spike', r.spike === null ? '—' : '×' + r.spike.toFixed(1), r.spike !== null && r.spike >= 3 ? 'lv-hot' : '');
    }

    // ---------- свічки 1h / 4h ----------
    const feedSource = () => (window.liveFeed && window.liveFeed.source ? window.liveFeed.source() : 'binance');
    async function fetchKlines(source, sym, tf) {
        const url = C.klineUrl(source, sym, tf, 60);
        if (!url) return [];
        const ctl = typeof AbortController !== 'undefined' ? new AbortController() : null;
        const t = ctl ? setTimeout(() => ctl.abort(), 8000) : null;
        try {
            const r = await fetch(url, ctl ? { signal: ctl.signal } : undefined);
            if (!r.ok) throw new Error('HTTP ' + r.status);
            const c = C.parseKlines(source, await r.json());
            if (!c.length) throw new Error('порожньо');
            return c;
        } finally { if (t) clearTimeout(t); }
    }
    // Кеш свічок старшого таймфрейму: повертає масив або null (ще вантажиться) і сам дочитує застарілі
    function htfCandles(sym, tf) {
        const src = feedSource();
        const key = `${src}|${sym}|${tf}`;
        const e = htf.get(key);
        const fresh = e && e.candles && Date.now() - e.at < (HTF_TTL[tf] || 60e3);
        if (!fresh && !(e && e.pending)) {
            const entry = { at: e ? e.at : 0, candles: e ? e.candles : null, pending: true, failed: false };
            htf.set(key, entry);
            fetchKlines(src, sym, tf)
                .catch(() => (src === 'binance' ? fetchKlines('bybit', sym, tf) : Promise.reject(new Error('недоступно'))))   // Binance мовчить — пробуємо Bybit
                .then(c => { entry.candles = c; entry.at = Date.now(); })
                .catch(() => { entry.failed = true; entry.at = Date.now(); })
                .finally(() => {
                    entry.pending = false;
                    if (visible()) $('chGrid').querySelectorAll(`.ch-card[data-sym="${sym}"]`).forEach(draw);
                });
        }
        return e && e.candles ? e.candles : (e && e.failed ? [] : null);
    }

    function draw(card) {
        const cv = card.querySelector('canvas');
        const sym = card.dataset.sym;
        if (!cv || !window.liveFeed || !window.liveFeed.getCandles) return;
        const tf = cardTf[sym] || space().tf;
        const hc = C.isHtf(tf) ? htfCandles(sym, tf) : null;
        const candles = C.isHtf(tf) ? (hc || []).slice(-60) : C.candlesFor(window.liveFeed.getCandles(sym), tf, window.Metrics.aggregate, 60);
        const dpr = window.devicePixelRatio || 1;
        const w = Math.max(10, cv.clientWidth), h = Math.max(10, cv.clientHeight);
        if (cv.width !== Math.round(w * dpr) || cv.height !== Math.round(h * dpr)) { cv.width = Math.round(w * dpr); cv.height = Math.round(h * dpr); }
        const ctx = cv.getContext && cv.getContext('2d');
        if (!ctx) return;
        ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
        ctx.clearRect(0, 0, w, h);
        const css = getComputedStyle(document.documentElement);
        const upC = css.getPropertyValue('--up').trim() || '#34D399', dnC = css.getPropertyValue('--dn').trim() || '#FB7185';
        const muC = css.getPropertyValue('--mu').trim() || '#8A93A6', acC = css.getPropertyValue('--ac').trim() || '#22D3EE';
        const labelW = 58;
        const volH = Math.round(h * 0.2);
        const L = C.layout(candles, w - labelW, h, 6, volH);
        if (!L.items.length) {
            ctx.fillStyle = muC; ctx.font = '12px Inter, sans-serif'; ctx.textAlign = 'center';
            ctx.fillText(C.isHtf(tf) && hc === null ? `Завантажую свічки ${tf}…` : C.isHtf(tf) ? `Свічки ${tf} недоступні` : 'Чекаю свічки…', w / 2, h / 2);
            return;
        }
        // обсяг — напівпрозорі стовпчики внизу, колір свічки
        ctx.globalAlpha = 0.35;
        for (const it of L.items) { if (!it.vh) continue; ctx.fillStyle = it.up ? upC : dnC; ctx.fillRect(it.x, it.vy, it.w, it.vh); }
        ctx.globalAlpha = 1;
        for (const it of L.items) {
            const col = it.up ? upC : dnC;
            ctx.strokeStyle = col; ctx.fillStyle = col; ctx.lineWidth = 1;
            ctx.beginPath(); ctx.moveTo(Math.round(it.cx) + 0.5, it.hi); ctx.lineTo(Math.round(it.cx) + 0.5, it.lo); ctx.stroke();
            ctx.fillRect(it.x, it.y, it.w, it.h);
        }
        // лінія й мітка останньої ціни, межі діапазону
        ctx.setLineDash([3, 3]); ctx.strokeStyle = acC;
        ctx.beginPath(); ctx.moveTo(0, L.lastY); ctx.lineTo(w - labelW, L.lastY); ctx.stroke(); ctx.setLineDash([]);
        ctx.font = '10px "JetBrains Mono", monospace'; ctx.textAlign = 'left';
        ctx.fillStyle = muC;
        ctx.fillText(price(L.max), w - labelW + 4, 12);
        ctx.fillText(price(L.min), w - labelW + 4, h - volH - 4);
        ctx.fillStyle = acC;
        ctx.fillText(price(candles[candles.length - 1].close), w - labelW + 4, Math.min(h - 16, Math.max(24, L.lastY + 3)));
    }

    function render() {
        if (!visible()) return;
        const grid = $('chGrid');
        const s = space();
        grid.style.setProperty('--ch-cols', s.cols);
        const picked = C.pickRows(rows, s, st.favs);
        const syms = picked.map(r => r.symbol);
        $('chCount').textContent = rows.length ? `${picked.length} з ${rows.length} монет${feedSource() === 'bybit' ? ' · Bybit' : ''}` : '';
        if (!rows.length) {
            grid.innerHTML = '<p class="lv-empty">Чекаю дані з біржі… Сітка з\'явиться, щойно прийдуть перші свічки (Binance Futures, а якщо він не відповідає — Bybit).</p>';
            shown = [];
            return;
        }
        if (!picked.length) {
            grid.innerHTML = `<p class="lv-empty">${s.favOnly ? 'В обраному немає монет із потоку. Додайте зірочкою на картці.' : 'Жодна монета не проходить фільтри цього простору.'}</p>`;
            shown = [];
            return;
        }
        if (syms.join() !== shown.join()) {
            grid.innerHTML = picked.map(cardHtml).join('');
            shown = syms;
        }
        const bySym = new Map(picked.map(r => [r.symbol, r]));
        grid.querySelectorAll('.ch-card').forEach(card => {
            const r = bySym.get(card.dataset.sym);
            if (r) fillStats(card, r);
            draw(card);
        });
    }

    function rebuild() { shown = []; renderSpaces(); renderControls(); render(); }

    function bind() {
        $('chSpaces').addEventListener('click', e => {
            const b = e.target.closest('button');
            if (!b) return;
            if (b.hasAttribute('data-space-add')) st = C.addSpace(st, '');
            else st.active = +b.dataset.space;
            save(); rebuild();
        });
        $('chDel').addEventListener('click', () => {
            if (st.spaces.length <= 1) return;
            if (!confirm(`Видалити робочий простір «${space().name}»?`)) return;
            st = C.removeSpace(st, st.active); save(); rebuild();
        });
        $('chName').addEventListener('change', e => { setSpace({ name: e.target.value }); renderSpaces(); });
        $('chSort').addEventListener('change', e => { setSpace({ sort: e.target.value }); render(); });
        $('chLimit').addEventListener('change', e => { setSpace({ limit: +e.target.value }); render(); });
        $('chTf').addEventListener('click', e => {
            const b = e.target.closest('[data-tf]'); if (!b) return;
            setSpace({ tf: b.dataset.tf });
            for (const k of Object.keys(cardTf)) delete cardTf[k];
            shown = []; renderControls(); render();
        });
        $('chCols').addEventListener('click', e => {
            const b = e.target.closest('[data-cols]'); if (!b) return;
            setSpace({ cols: +b.dataset.cols }); renderControls(); render();
        });
        $('chSearch').addEventListener('input', e => { setSpace({ search: e.target.value }); render(); });
        $('chMinVol').addEventListener('input', e => { setSpace({ minVol1h: Math.max(0, parseFloat(e.target.value) || 0) * 1e6 }); render(); });
        $('chMinNatr').addEventListener('input', e => { setSpace({ minNatr: Math.max(0, parseFloat(e.target.value) || 0) }); render(); });
        $('chFavOnly').addEventListener('change', e => { setSpace({ favOnly: e.target.checked }); render(); });
        $('chCompact').addEventListener('change', e => { st.compact = e.target.checked; save(); shown = []; render(); });

        $('chGrid').addEventListener('click', e => {
            const card = e.target.closest('.ch-card'); if (!card) return;
            const sym = card.dataset.sym;
            if (e.target.closest('[data-fav]')) { st = C.toggleFav(st, sym); save(); shown = []; render(); return; }
            const t = e.target.closest('[data-ctf]');
            if (t) { cardTf[sym] = t.dataset.ctf; card.querySelectorAll('[data-ctf]').forEach(x => x.classList.toggle('ch-on', x === t)); draw(card); return; }
            if (e.target.closest('[data-assist]') && window.openAssist) { window.openAssist(sym); return; }
            if (e.target.closest('[data-open]') && window.openFuturesChart) window.openFuturesChart(sym);
        });

        window.addEventListener('scope:rows', e => { rows = Array.isArray(e.detail) ? e.detail : []; render(); });
        let rt = null;
        window.addEventListener('resize', () => { clearTimeout(rt); rt = setTimeout(() => { if (visible()) $('chGrid').querySelectorAll('.ch-card').forEach(draw); }, 150); });
    }

    function start() {
        if (!$('view-charts')) return;
        if (window.liveFeed && window.liveFeed.getRows) rows = window.liveFeed.getRows();
        bind();
        renderSpaces(); renderControls();
        window.renderCharts = () => { if (window.liveFeed && window.liveFeed.getRows && !rows.length) rows = window.liveFeed.getRows(); shown = []; render(); };
        window.renderCharts();      // вкладку могли відкрити посиланням …/#charts ще до цього скрипта (nav.js)
    }

    window.addEventListener('DOMContentLoaded', start);
})();
