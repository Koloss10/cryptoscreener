// Вкладка «Плотності» (таблиця або карта «кола») і шар плотностей на графіку. Дані — density-feed.js (книги ордерів
// Binance Futures; коли скрінер на запасному джерелі — Bybit), усі вісім бірж одразу (exchange-books.js, MEXC — через сервер) або серверний збирач 24/7 (market-server.js, Bybit). Розкладка карти — densmap-core.js.
(function () {
    'use strict';

    const STORE_KEY = 'cs_dens_v1';
    const UNIVERSE = 30;                       // скільки найліквідніших монет опитуємо
    const STATUS_TEXT = { idle: 'Очікування', live: 'Наживо', limited: 'Ліміт Binance: пауза', error: 'Помилка' };
    const state = { sortKey: 'usd', sortDir: 'desc', minUsd: 200000, maxDist: 2, mode: 'table', src: 'live', ex: '', status: 'idle', detail: '', server: null, serverErr: '' };
    let mapItems = [];
    const others = new Map();                  // біржа → { feed, status, detail }; опитуються лише в режимі «Усі біржі»
    const X = window.ExchangeBooks;
    const NAMES = { ...X.NAMES, mexc: 'MEXC' }, ALL = [...X.EXCHANGES, 'mexc'];       // MEXC не дозволяє читання з браузера: її книги читає сервер
    const COLUMNS = [
        { key: 'symbol', label: 'Монета' },
        { key: 'ex', label: 'Біржа', all: true },
        { key: 'side', label: 'Бік' },
        { key: 'price', label: 'Ціна', fmt: v => '$' + window.fmt(v) },
        { key: 'usd', label: 'Розмір', fmt: v => '$' + window.fmtK(v) },
        { key: 'ratio', label: 'До норми', fmt: v => '×' + v.toFixed(0) },
        { key: 'distPct', label: 'Відстань', fmt: v => v.toFixed(2) + '%' },
        { key: 'eatMin', label: 'Розїдання', fmt: v => (v < 1 ? '<1' : v < 100 ? v.toFixed(0) : '99+') + ' хв' },
        { key: 'ageMs', label: 'Стоїть', fmt: v => window.MarketCore.ageText(v) },
        { key: 'depth', label: 'Глибина книги' }
    ];
    const blocked = sym => !!(window.scopeBlacklist && window.scopeBlacklist.has(sym));
    const openCoinSym = () => (visible('view-coins') && window.coinsSymbol ? window.coinsSymbol() : null);
    const esc = s => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
    const visible = id => { const el = document.getElementById(id); return !!el && !el.classList.contains('hidden'); };

    function load() {
        try {
            const s = JSON.parse(localStorage.getItem(STORE_KEY) || 'null');
            if (s && typeof s === 'object') {
                if (COLUMNS.some(c => c.key === s.sortKey)) state.sortKey = s.sortKey;
                if (s.sortDir === 'asc' || s.sortDir === 'desc') state.sortDir = s.sortDir;
                if (Number.isFinite(s.minUsd) && s.minUsd >= 0) state.minUsd = s.minUsd;
                if (Number.isFinite(s.maxDist) && s.maxDist > 0) state.maxDist = s.maxDist;
                if (s.mode === 'map' || s.mode === 'table') state.mode = s.mode;
                if (['live', 'server', 'all'].includes(s.src)) state.src = s.src;
                if (ALL.includes(s.ex)) state.ex = s.ex;
            }
        } catch (e) { /* сховище недоступне — лишаються значення за замовчуванням */ }
    }
    function save() {
        try { localStorage.setItem(STORE_KEY, JSON.stringify({ sortKey: state.sortKey, sortDir: state.sortDir, minUsd: state.minUsd, maxDist: state.maxDist, mode: state.mode, src: state.src, ex: state.ex })); }
        catch (e) { /* приватний режим: налаштування не збережуться */ }
    }

    function sortValue(w, key) {
        if (key === 'depth') return w.coverage ? Math.min(w.coverage.bidPct, w.coverage.askPct) : null;
        return w[key];
    }

    const onServer = () => state.src === 'server';
    const everywhere = () => state.src === 'all';
    const primaryEx = () => (window.liveFeed && window.liveFeed.source && window.liveFeed.source() === 'bybit' ? 'bybit' : 'binance');
    const activeOthers = () => [...others].filter(([ex]) => ex !== primaryEx());
    const manyWalls = () => [...window.densFeed.getAll().map(w => ({ ...w, ex: primaryEx() })), ...activeOthers().flatMap(([ex, o]) => o.feed.getAll().map(w => ({ ...w, ex })))]
        .filter(w => !state.ex || w.ex === state.ex);
    const columns = () => COLUMNS.filter(c => !c.all || everywhere());
    const allWalls = () => (everywhere() ? manyWalls() : onServer() ? window.MarketCore.walls(state.server && state.server.data, Date.now()) : window.densFeed.getAll());

    // Статус вибраного джерела: { chip, text, detail }
    function sourceStatus() {
        if (everywhere()) {
            const list = [[primaryEx(), state], ...activeOthers()], bad = list.filter(([, o]) => o.status === 'error' || o.status === 'limited');
            const live = list.filter(([, o]) => o.status === 'live').length;
            return { src: `${live} з ${list.length} бірж`, chip: live ? 'live' : bad.length ? 'error' : 'connecting', text: live ? 'Наживо' : bad.length ? 'Помилка' : 'Очікування',
                detail: bad.length ? `Не відповідають: ${bad.map(([ex, o]) => `${NAMES[ex]} (${o.detail})`).join(', ')}. Спробуємо знову автоматично.` : '' };
        }
        if (!onServer()) {
            const src = window.liveFeed && window.liveFeed.source && window.liveFeed.source() === 'bybit' ? 'Bybit' : 'Binance Futures';
            return { src, chip: state.status === 'idle' ? 'connecting' : state.status === 'limited' ? 'reconnecting' : state.status, text: STATUS_TEXT[state.status] || state.status,
                detail: state.detail && state.status !== 'live' ? `${src}: ${state.detail}. Спробуємо знову автоматично.` : '' };
        }
        const src = 'Bybit, сервер 24/7', s = state.server;
        if (state.serverErr) return { src, chip: 'error', text: 'Помилка', detail: `Сервер: ${state.serverErr}. Спробуємо знову за хвилину.` };
        if (!s) return { src, chip: 'connecting', text: 'Завантаження', detail: '' };
        if (!s.data) return { src, chip: 'connecting', text: 'Очікування', detail: 'Сервер ще не зібрав плотності.' };
        const stale = window.MarketCore.isStale(s.data.at, Date.now());
        return { src, chip: stale ? 'reconnecting' : 'live', text: stale ? 'Застаріло' : 'Сервер',
            detail: stale ? `Сервер не оновлював плотності ${window.MarketCore.ageText(Date.now() - s.data.at)}: заявок уже може не бути.` : '' };
    }

    function rows() {
        const list = allWalls().filter(w => !blocked(w.symbol) && w.usd >= state.minUsd && w.distPct <= state.maxDist);
        const sign = state.sortDir === 'asc' ? 1 : -1;
        return list.sort((a, b) => {
            const av = sortValue(a, state.sortKey), bv = sortValue(b, state.sortKey);
            if (av === null || av === undefined) return 1;
            if (bv === null || bv === undefined) return -1;
            return typeof av === 'string' ? sign * av.localeCompare(bv) : sign * (av - bv);
        });
    }

    function cell(col, w) {
        if (col.key === 'symbol') return `<td>${esc(w.symbol.replace(/USDT$/, ''))}<span class="lv-mu"> /USDT</span></td>`;
        if (col.key === 'ex') return `<td>${esc(NAMES[w.ex] || '')}</td>`;
        if (col.key === 'side') return `<td class="${w.side === 'bid' ? 'lv-up' : 'lv-dn'}">${w.side === 'bid' ? 'ПОКУПЦІ ▲' : 'ПРОДАВЦІ ▼'}</td>`;
        if (col.key === 'depth') return w.coverage ? `<td class="lv-mu">±${Math.min(w.coverage.bidPct, w.coverage.askPct).toFixed(2)}%</td>` : '<td class="lv-mu">—</td>';
        const v = w[col.key];
        return v === null || v === undefined ? '<td class="lv-mu">—</td>' : `<td>${esc(col.fmt(v))}</td>`;
    }

    function render() {
        if (!visible('view-dens')) return;
        const list = rows();
        document.getElementById('dsHead').innerHTML = '<tr>' + columns().map(c =>
            `<th data-k="${c.key}" ${c.key === state.sortKey ? `aria-sort="${state.sortDir === 'asc' ? 'ascending' : 'descending'}"` : ''}>${c.label}${c.key === state.sortKey ? (state.sortDir === 'asc' ? ' ▲' : ' ▼') : ''}</th>`).join('') + '</tr>';
        const body = document.getElementById('dsBody');
        const hasAny = allWalls().length > 0, st = sourceStatus();
        body.innerHTML = list.length
            ? list.map(w => `<tr data-sym="${esc(w.symbol)}" tabindex="0">${columns().map(c => cell(c, w)).join('')}</tr>`).join('')
            : `<tr><td colspan="${columns().length}" class="lv-empty">${hasAny ? 'Жодна плотність не пройшла фільтри.' : (!onServer() && state.status === 'live' ? 'Збираємо книги ордерів: монети опитуються по черзі (≈ 1 за 2.5 с)…' : 'Очікуємо дані…')}</td></tr>`;
        const chip = document.getElementById('dsStatus');
        chip.textContent = st.text;
        chip.dataset.s = st.chip;
        const detail = document.getElementById('dsDetail');
        detail.hidden = !st.detail;
        detail.textContent = st.detail;
        document.getElementById('dsCount').textContent = `${list.length} плотностей · ${st.src}`;
        document.querySelectorAll('#dsSrc [data-src]').forEach(b => { const on = b.dataset.src === state.src; b.classList.toggle('ch-on', on); b.setAttribute('aria-pressed', String(on)); });
        document.querySelectorAll('#dsMode [data-mode]').forEach(b => { const on = b.dataset.mode === state.mode; b.classList.toggle('ch-on', on); b.setAttribute('aria-pressed', String(on)); });
        document.getElementById('dsExWrap').hidden = !everywhere();
        document.getElementById('dsTableWrap').hidden = state.mode !== 'table';
        document.getElementById('dsMapWrap').hidden = state.mode !== 'map';
        if (window.densLooks) window.densLooks.render(list, state.mode === 'table');
        if (state.mode === 'map') drawMap(list);
    }

    function drawMap(list) {
        const cv = document.getElementById('dsMap');
        const dpr = window.devicePixelRatio || 1, w = Math.max(10, cv.clientWidth), h = Math.max(10, cv.clientHeight);
        if (cv.width !== Math.round(w * dpr) || cv.height !== Math.round(h * dpr)) { cv.width = Math.round(w * dpr); cv.height = Math.round(h * dpr); }
        const ctx = cv.getContext && cv.getContext('2d');
        if (!ctx) return;
        ctx.setTransform(dpr, 0, 0, dpr, 0, 0); ctx.clearRect(0, 0, w, h);
        const css = getComputedStyle(document.documentElement);
        const upC = css.getPropertyValue('--up').trim() || '#34D399', dnC = css.getPropertyValue('--dn').trim() || '#FB7185';
        const muC = css.getPropertyValue('--mu').trim() || '#8A93A6', goldC = css.getPropertyValue('--warn').trim() || '#FBBF24';
        const L = window.DensMap.layout(list, w, h, state.maxDist);
        mapItems = L.items;
        ctx.strokeStyle = muC; ctx.fillStyle = muC; ctx.font = '10px "IBM Plex Sans", sans-serif'; ctx.textAlign = 'center';
        ctx.globalAlpha = 0.5;
        for (const ring of L.rings) { ctx.beginPath(); ctx.arc(L.cx, L.cy, ring.r, 0, Math.PI * 2); ctx.stroke(); ctx.fillText(`${ring.pct}%`, L.cx + ring.r - 12, L.cy - 4); }
        ctx.beginPath(); ctx.moveTo(L.cx - L.R, L.cy); ctx.lineTo(L.cx + L.R, L.cy); ctx.stroke();
        ctx.globalAlpha = 1; ctx.fillText('ціна', L.cx, L.cy + 4);
        ctx.fillText('продавці ▲', L.cx, 12); ctx.fillText('покупці ▼', L.cx, h - 4);
        for (const it of L.items) {
            const col = it.wall.side === 'bid' ? upC : dnC;
            ctx.globalAlpha = 0.35; ctx.fillStyle = col; ctx.beginPath(); ctx.arc(it.x, it.y, it.r, 0, Math.PI * 2); ctx.fill();
            ctx.globalAlpha = 1; ctx.strokeStyle = it.gold ? goldC : col; ctx.lineWidth = it.gold ? 2.5 : 1; ctx.stroke(); ctx.lineWidth = 1;
            if (it.r >= 9) {
                ctx.fillStyle = '#E6EAF2'; ctx.font = '600 10px "IBM Plex Sans", sans-serif';
                ctx.fillText(it.wall.symbol.replace(/USDT$/, ''), it.x, it.y - 1);
                ctx.font = '9px "IBM Plex Mono", monospace'; ctx.fillText('$' + window.fmtK(it.wall.usd), it.x, it.y + 10);
            }
        }
    }

    function bind() {
        document.getElementById('dsHead').addEventListener('click', e => {
            const th = e.target.closest('th[data-k]');
            if (!th) return;
            state.sortDir = th.dataset.k === state.sortKey ? (state.sortDir === 'desc' ? 'asc' : 'desc') : (th.dataset.k === 'symbol' ? 'asc' : 'desc');
            state.sortKey = th.dataset.k;
            save(); render();
        });
        const body = document.getElementById('dsBody');
        body.addEventListener('click', e => { const tr = e.target.closest('tr[data-sym]'); if (tr) window.openFuturesChart(tr.dataset.sym); });
        body.addEventListener('keydown', e => { if (e.key === 'Enter') { const tr = e.target.closest('tr[data-sym]'); if (tr) window.openFuturesChart(tr.dataset.sym); } });
        document.getElementById('dsMode').addEventListener('click', e => {
            const b = e.target.closest('[data-mode]'); if (!b) return;
            state.mode = b.dataset.mode; save(); render();
        });
        document.getElementById('dsSrc').addEventListener('click', e => {
            const b = e.target.closest('[data-src]'); if (!b) return;
            state.src = b.dataset.src; save(); render();
            if (onServer()) loadServer();
            if (everywhere()) loadMexc();
        });
        const exSel = document.getElementById('dsEx');
        exSel.innerHTML = '<option value="">Усі</option>' + ALL.map(ex => `<option value="${ex}"${ex === state.ex ? ' selected' : ''}>${esc(NAMES[ex])}</option>`).join('');
        exSel.addEventListener('change', () => { state.ex = exSel.value; save(); render(); });
        document.getElementById('dsMap').addEventListener('click', e => {
            const r = e.currentTarget.getBoundingClientRect();
            const it = window.DensMap.hit(mapItems, e.clientX - r.left, e.clientY - r.top);
            if (!it) return;
            if (window.openCoin) window.openCoin(it.wall.symbol); else window.openFuturesChart(it.wall.symbol);
        });
        const usd = document.getElementById('dsMinUsd'), dist = document.getElementById('dsMaxDist');
        usd.value = state.minUsd / 1000; dist.value = state.maxDist;
        usd.addEventListener('input', () => { state.minUsd = Math.max(0, parseFloat(usd.value) || 0) * 1000; save(); render(); });
        dist.addEventListener('input', () => { state.maxDist = Math.max(0.01, parseFloat(dist.value) || 5); save(); render(); });
    }

    let loadServer = () => {}, loadMexc = () => {};
    // MEXC через серверний збирач: той самий вигляд, що й у решти бірж
    function startMexc() {
        const slot = { status: 'idle', detail: '', fact: null };
        slot.feed = { getAll: () => (slot.status === 'live' ? window.MarketCore.walls(slot.fact && slot.fact.data, Date.now()) : []) };
        others.set('mexc', slot);
        const set = (status, detail) => { slot.status = status; slot.detail = detail; render(); };
        loadMexc = window.marketServer.watch(() => everywhere() && visible('view-dens'), async () => {
            try {
                const f = await window.marketServer.fact('mexc');
                return () => { slot.fact = f; if (f && f.data && !window.MarketCore.isStale(f.data.at, Date.now())) set('live', ''); else set('error', 'сервер ще не оновив дані'); };
            } catch (e) { return () => set('error', e.message); }
        });
    }
    function start() {
        load();
        loadServer = window.marketServer.watch(() => onServer() && visible('view-dens'), async () => {
            try { const f = await window.marketServer.fact('dens'); return () => { state.server = f || { data: null }; state.serverErr = ''; render(); }; }
            catch (e) { return () => { state.serverErr = e.message; render(); }; }
        });
        bind();
        window.densFeed = window.DensityFeed.createDensityFeed({
            Density: window.Density,
            fetchImpl: (u, o) => fetch(u, o),
            now: () => Date.now(),
            // ті самі найліквідніші крипто-монети, що в скрінері; метрики обсягу — для «розїдання»
            getSymbols: () => (window.liveFeed ? window.liveFeed.getRows() : [])
                // монету з чорного списку не опитуємо, хіба що її графік зараз відкрито в «Монетах»
                .filter(r => r.vol24 !== null && (!blocked(r.symbol) || r.symbol === openCoinSym())).sort((a, b) => b.vol24 - a.vol24).slice(0, UNIVERSE)
                .map(r => ({ symbol: r.symbol, vol1h: r.vol1h, vol24: r.vol24 })),
            getPriority: openCoinSym,
            // плотності потрібні й на графіках сітки та «Монет»
            isActive: () => !document.hidden && ['view-dens', 'view-form', 'view-charts', 'view-coins', 'view-cons'].some(visible),
            getSource: () => (window.liveFeed && window.liveFeed.source ? window.liveFeed.source() : 'binance'),
            onUpdate: () => {
                render();
                if (window.redrawCharts) window.redrawCharts();
            },
            onStatus: (s, detail) => { state.status = s; state.detail = detail || ''; render(); },
            opts: { minUsd: 100000, minRatio: 8, maxDistPct: 5, perSide: 3 }
        });
        // решта бірж: кожна зі своїм таймером, лише поки відкрито «Плотності» в режимі «Усі біржі»
        const books = X.createBooks({ fetchImpl: (u, o) => fetch(u, o) });
        const topSymbols = () => (window.liveFeed ? window.liveFeed.getRows() : []).filter(r => r.vol24 !== null && !blocked(r.symbol))
            .sort((a, b) => b.vol24 - a.vol24).slice(0, UNIVERSE).map(r => ({ symbol: r.symbol }));      // без обсягу: на цій біржі він інший, тож «Розїдання» не рахуємо
        for (const ex of X.EXCHANGES) {
            const slot = { status: 'idle', detail: '' };
            slot.feed = window.DensityFeed.createDensityFeed({
                Density: window.Density, now: () => Date.now(), getSymbols: topSymbols,
                loadBook: sym => books.load(ex, sym, { wide: true }),
                isActive: () => !document.hidden && everywhere() && visible('view-dens') && ex !== primaryEx(),
                onUpdate: render, onStatus: (s, detail) => { slot.status = s; slot.detail = detail || ''; render(); },
                opts: { minUsd: 50000, minRatio: 8, maxDistPct: 5, perSide: 3 }
            });
            others.set(ex, slot);
            slot.feed.start();
        }
        startMexc();
        window.addEventListener('scope:blacklist', render);
        window.renderDens = render;
        window.densFeed.start();
        render();
    }

    window.addEventListener('DOMContentLoaded', start);
})();
