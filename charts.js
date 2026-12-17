// Вкладка «Графіки»: сітка власних міні-графіків монет Binance Futures, відсортованих за правилом робочого простору.
// Дані — той самий потік, що й у «Скринері» (feed.js через live.js: подія scope:rows і window.liveFeed.getCandles;
// коли Binance не відповідає — запасне джерело Bybit). Свічки 1h, 4h і 1d, а також давнішу історію 1m–15m
// картка дочитує з REST тієї самої біржі.
// Картки інтерактивні: колесо миші й щипок двома пальцями — масштаб, перетягування — прокрутка історії,
// подвійний клік — назад до останніх свічок, під курсором — хрестик з ціною й часом.
// Логіка відбору, свічок і розкладки — у charts-core.js (чисті функції, tests/charts-core.test.js).
(function () {
    'use strict';

    const C = window.ChartsCore;
    const STORE_KEY = 'okavo_scope_charts_v1';
    const PHONE_KEY = 'okavo_scope_charts_phone_limit';   // скільки карток показувати на телефоні (окремо від простору)
    const PHONE_DEFAULT = 4;
    let st = load();
    let phoneLimit = loadPhoneLimit();
    let rows = [];
    let shown = [];          // символи, що зараз у сітці (порядок)
    const rowBy = new Map(); // монета → останній рядок метрик (для денних максимуму й мінімуму на графіку)
    const orderCache = {};   // номер простору → { at, syms } — порядок до наступного пересортування
    const cardTf = {};       // таймфрейм окремої картки (поверх таймфрейму простору), лише до перезавантаження
    const hist = new Map();  // «джерело|монета|tf» → { at, candles, pending, failed, limit } — свічки з REST
    const HTF_TTL = { '1h': 60e3, '4h': 180e3, '1d': 300e3 };
    const LTF_TTL = 300e3;   // історія 1m–15m потрібна лише для давньої частини графіка: свіже дає потік
    const views = {};        // монета → { tf, bars, end, want } — масштаб і прокрутка картки, лише до перезавантаження
    const hover = {};        // монета → { x, y } — хрестик під курсором

    function load() {
        try { return C.normalizeState(JSON.parse(localStorage.getItem(STORE_KEY) || 'null')); }
        catch (e) { return C.normalizeState(null); }
    }
    function save() { try { localStorage.setItem(STORE_KEY, JSON.stringify(st)); } catch (e) { /* приватний режим — без збереження */ } }
    function loadPhoneLimit() {
        try { const n = +localStorage.getItem(PHONE_KEY); return C.LIMITS.includes(n) ? n : PHONE_DEFAULT; }
        catch (e) { return PHONE_DEFAULT; }
    }
    // Телефон: вузький екран, сітка в одну колонку. Там менше карток за замовчуванням, бо кожна — це полотно й свої свічки
    const phoneMq = typeof window.matchMedia === 'function' ? window.matchMedia('(max-width: 639px)') : null;
    const isPhone = () => !!(phoneMq && phoneMq.matches);
    const limitNow = () => (isPhone() ? phoneLimit : (C.LIMITS.includes(space().limit) ? space().limit : 9));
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
        const lim = limitNow();
        $('chLimit').innerHTML = C.LIMITS.map(n => `<option value="${n}"${n === lim ? ' selected' : ''}>${n}</option>`).join('');
        $('chLimit').title = isPhone() ? 'На цьому телефоні (окреме налаштування, простір на комп\'ютері не змінюється)' : '';
        $('chBars').innerHTML = C.BARS.map(n => `<option value="${n}"${n === s.bars ? ' selected' : ''}>${n}</option>`).join('');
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
        delete orderCache[st.active];      // інші фільтри чи правила — сортуємо заново
        save();
    }
    // Простір з майстра (charts-wizard.js): замінює поточний або додається новим
    function applySpace(next, asNew) {
        if (!next) return;
        if (asNew) {
            if (st.spaces.length >= C.MAX_SPACES) return;     // більше просторів не можна — поточний не перезаписуємо
            st = C.addSpace(st, '');
        }
        st.spaces[st.active] = C.normalizeSpace(next, st.active);
        delete orderCache[st.active];
        for (const k of Object.keys(views)) delete views[k];
        for (const k of Object.keys(cardTf)) delete cardTf[k];
        save(); rebuild();
    }

    // ---------- сітка ----------
    function cardHtml(r, i) {
        const tf = cardTf[r.symbol] || space().tf;
        const fav = st.favs.includes(r.symbol);
        const base = r.symbol.replace(/USDT$/, '');
        return `<article class="ch-card" data-sym="${esc(r.symbol)}">
  <header class="ch-head">
    <span class="ch-rank">${i + 1}</span>
    <button type="button" class="ch-sym" data-open title="Відкрити на великому графіку">${esc(base)}<span class="lv-mu">/USDT</span></button>
    <span class="ch-tfs" role="group" aria-label="Таймфрейм картки">${Object.keys(C.TFS).map(t => `<button type="button" class="ch-mini${t === tf ? ' ch-on' : ''}" data-ctf="${t}">${t}</button>`).join('')}</span>
    <button type="button" class="ch-bot" data-assist title="Торговий помічник: сигнал і план угоди" aria-label="Торговий помічник">🤖</button>
    <span class="ch-badge" data-badge hidden></span>
    <button type="button" class="ch-fav${fav ? ' ch-on' : ''}" data-fav aria-pressed="${fav}" title="${fav ? 'Прибрати з обраного' : 'В обране'}" aria-label="Обране">${fav ? '★' : '☆'}</button>
    <button type="button" class="ch-full" data-coin title="Відкрити на великому графіку (вкладка «Монети»)" aria-label="Великий графік">⤢</button>
  </header>
  <dl class="ch-stats"${st.compact ? ' hidden' : ''}>
    <div><dt>Ціна</dt><dd data-m="price"></dd></div>
    <div><dt>24г</dt><dd data-m="chg24"></dd></div>
    <div><dt>1г</dt><dd data-m="chg60"></dd></div>
    <div><dt>Обсяг 24г</dt><dd data-m="vol24"></dd></div>
    <div><dt>NATR 5m</dt><dd data-m="natr5"></dd></div>
    <div><dt>Сплеск</dt><dd data-m="spike"></dd></div>
    <div><dt>Угоди 1г</dt><dd data-m="trades1h"></dd></div>
    <div><dt>Кор BTC</dt><dd data-m="corrBtc"></dd></div>
  </dl>
  <canvas class="ch-canvas" aria-label="Графік ${esc(base)}: колесо або щипок — масштаб, перетягування — прокрутка, подвійний клік — до останніх свічок" role="img"></canvas>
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
        const tr = r.trades1h;
        set('trades1h', tr === null || tr === undefined ? '—' : tr >= 1e6 ? (tr / 1e6).toFixed(1) + 'M' : tr >= 1e3 ? (tr / 1e3).toFixed(1) + 'K' : String(tr));
        set('corrBtc', r.corrBtc === null || r.corrBtc === undefined ? '—' : Math.round(r.corrBtc) + '%');
    }

    // ---------- свічки з біржі (REST): 1h / 4h / 1d і давня історія 1m–15m ----------
    const feedSource = () => (window.liveFeed && window.liveFeed.source ? window.liveFeed.source() : 'binance');
    async function fetchKlines(source, sym, tf, limit) {
        const url = C.klineUrl(source, sym, tf, limit);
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
    // Скільки свічок просити: з запасом, але не більше, ніж біржа дає за раз
    const askLimit = need => Math.max(60, Math.min(C.MAX_HISTORY, Math.ceil(need) + 10));
    // Кеш свічок з біржі: повертає масив або null (ще вантажиться) і сам дочитує застарілі або закороткі
    function histCandles(sym, tf, need) {
        const src = feedSource();
        const key = `${src}|${sym}|${tf}`;
        const e = hist.get(key);
        const ttl = C.isHtf(tf) ? (HTF_TTL[tf] || 60e3) : LTF_TTL;
        const limit = askLimit(need);
        const fresh = e && e.candles && Date.now() - e.at < ttl;
        const tooShort = e && e.candles && !e.failed && e.limit < limit && e.candles.length >= e.limit;   // біржа мала більше — просимо ще
        if ((!fresh || tooShort) && !(e && e.pending)) {
            const entry = { at: e ? e.at : 0, candles: e ? e.candles : null, pending: true, failed: false, limit: e ? e.limit : 0 };
            hist.set(key, entry);
            fetchKlines(src, sym, tf, limit)
                .catch(() => (src === 'binance' ? fetchKlines('bybit', sym, tf, limit) : Promise.reject(new Error('недоступно'))))   // Binance мовчить — пробуємо Bybit
                .then(c => { entry.candles = c; entry.at = Date.now(); entry.limit = limit; })
                .catch(() => { entry.failed = true; entry.at = Date.now(); entry.limit = Math.max(entry.limit, limit); })
                .finally(() => {
                    entry.pending = false;
                    if (visible()) $('chGrid').querySelectorAll(`.ch-card[data-sym="${sym}"]`).forEach(draw);
                });
        }
        return e && e.candles ? e.candles : (e && e.failed ? [] : null);
    }

    // Картка може бути й поза сіткою (вкладка «Монети»): тоді таймфрейм, кількість свічок, ключ виду й налаштування
    // графіка задають її атрибути data-tf, data-bars, data-vk і data-opts
    const tfOf = card => card.dataset.tf || cardTf[card.dataset.sym] || space().tf;
    const vkOf = card => card.dataset.vk || card.dataset.sym;
    const barsOf = card => +card.dataset.bars || space().bars;
    function optsOf(card) {
        if (!card.dataset.opts) return space();
        try {
            const o = JSON.parse(card.dataset.opts);
            return { showVol: o.showVol !== false, dayRange: o.dayRange !== false, ema: Array.isArray(o.ema) ? o.ema : [], levels: o.levels !== false, trends: !!o.trends, walls: o.walls !== false, minTouches: o.minTouches || 3 };
        }
        catch (e) { return space(); }
    }
    // Вид картки (масштаб і прокрутка) для її поточного таймфрейму; новий таймфрейм — вид з нуля
    function viewOf(card) {
        const key = vkOf(card), tf = tfOf(card);
        const v = views[key];
        return v && v.tf === tf ? v : (views[key] = { tf, bars: barsOf(card), end: 0, want: 0 });
    }
    // Усі свічки картки: для 1h/4h/1d — з біржі; для 1m–15m — потік, а коли потрібно більше — ще й історія з біржі.
    // Повертає { candles, loading }.
    function cardCandles(sym, tf, v, bars) {
        const need = Math.max(bars, v.want || 0, v.bars + v.end);
        if (C.isHtf(tf)) {
            const hc = histCandles(sym, tf, need);
            return { candles: hc || [], loading: hc === null };
        }
        const live = C.candlesFor(window.liveFeed.getCandles(sym), tf, window.Metrics.aggregate, 100000);
        if (live.length >= need) return { candles: live, loading: false };
        const hc = histCandles(sym, tf, need);
        return { candles: C.mergeCandles(hc || [], live), loading: hc === null && !live.length };
    }

    const pad2 = n => String(n).padStart(2, '0');
    function timeLabel(ms, tf) {
        const d = new Date(ms);
        const day = `${pad2(d.getDate())}.${pad2(d.getMonth() + 1)}`;
        return tf === '1d' ? `${day}.${String(d.getFullYear()).slice(2)}` : `${day} ${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
    }

    const LABEL_W = 58;
    // Рівні й трендові лінії рахуються на всій історії картки; кеш, поки не прийшла нова свічка
    const lvCache = new Map();   // ключ виду → { key, levels, lines }
    function levelsFor(card, all, tf, opts) {
        if (!window.LevelsCore || (!opts.levels && !opts.trends) || !all.length) return { levels: [], lines: [] };
        const key = `${tf}|${all.length}|${all[all.length - 1].time}|${all[all.length - 1].close}|${opts.minTouches}|${opts.levels}|${opts.trends}`;
        const c = lvCache.get(vkOf(card));
        if (c && c.key === key) return c;
        const next = {
            key,
            levels: opts.levels ? window.LevelsCore.findLevels(all, { tf, minTouches: opts.minTouches }) : [],
            lines: opts.trends ? window.LevelsCore.findTrendLines(all, { tf }) : []
        };
        lvCache.set(vkOf(card), next);
        return next;
    }
    const providers = new Map();          // назва → () => свічки; картка з data-feed="назва" малює їх
    const usdK = v => (v >= 1e6 ? '$' + (v / 1e6).toFixed(1) + 'M' : '$' + Math.round(v / 1e3) + 'K');
    function draw(card) {
        const cv = card.querySelector('canvas');
        const sym = card.dataset.sym;
        if (!cv || !window.liveFeed || !window.liveFeed.getCandles) return;
        const tf = tfOf(card), opts = optsOf(card);
        const v0 = viewOf(card);
        const prov = card.dataset.feed && providers.get(card.dataset.feed);       // свої свічки (симулятор), а не потік біржі
        const { candles: all, loading } = prov ? { candles: prov() || [], loading: false } : cardCandles(sym, tf, v0, barsOf(card));
        const v = C.clampView(v0, all.length);
        card.dataset.view = `${v.bars},${v.end},${all.length}`;
        const candles = C.sliceView(all, v);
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
        const plotW = w - LABEL_W;
        const volH = opts.showVol ? Math.round(h * 0.2) : 0;
        const L = C.layout(candles, plotW, h, 6, volH);
        cv._layout = { L, plotW, count: candles.length };
        if (!L.items.length) {
            ctx.fillStyle = muC; ctx.font = '12px Inter, sans-serif'; ctx.textAlign = 'center';
            ctx.fillText(loading ? `Завантажую свічки ${tf}…` : C.isHtf(tf) ? `Свічки ${tf} недоступні` : 'Чекаю свічки…', w / 2, h / 2);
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
        const yOf = p => L.span > 0 ? L.pad + (L.max - p) / L.span * L.innerH : L.pad + L.innerH / 2;
        // EMA вибраних періодів (рахуються на всій історії картки, малюються у видимій частині)
        const EMA_C = { 20: '#FBBF24', 50: '#A78BFA', 200: '#60A5FA' };
        const first = all.length - v.end - candles.length;
        for (const n of opts.ema) {
            const line = C.emaLine(all, n).slice(first, first + candles.length);
            ctx.strokeStyle = EMA_C[n] || muC; ctx.lineWidth = 1.2; ctx.beginPath();
            let on = false;
            line.forEach((val, i) => {
                if (val === null) { on = false; return; }
                const x = L.items[i].cx, y = yOf(val);
                if (on) ctx.lineTo(x, y); else { ctx.moveTo(x, y); on = true; }
            });
            ctx.stroke(); ctx.lineWidth = 1;
        }
        // автоматичні рівні: опір — колір падіння, підтримка — росту; підпис — кількість дотиків
        const { levels, lines } = levelsFor(card, all, tf, opts);
        ctx.font = '9px Inter, sans-serif'; ctx.textAlign = 'left';
        for (const lv of levels) {
            if (!(lv.price >= L.min && lv.price <= L.max)) continue;
            const y = Math.round(yOf(lv.price)) + 0.5, col = lv.kind === 'resistance' ? dnC : upC;
            ctx.globalAlpha = 0.75; ctx.strokeStyle = col; ctx.lineWidth = 1;
            ctx.beginPath(); ctx.moveTo(0, y); ctx.lineTo(plotW, y); ctx.stroke();
            ctx.globalAlpha = 1; ctx.fillStyle = col; ctx.fillText(`×${lv.touches}`, plotW - 22, y - 2);
        }
        // трендові лінії: від першої точки (або лівого краю виду) до останньої свічки
        for (const ln of lines) {
            const slope = (ln.p2 - ln.p1) / (ln.i2 - ln.i1);
            const i0 = Math.max(ln.i1, first), i1 = Math.min(ln.i2, first + candles.length - 1);
            if (i1 <= i0) continue;
            const xAt = i => (i - first + 0.5) * L.step, pAt = i => ln.p1 + slope * (i - ln.i1);
            ctx.strokeStyle = ln.kind === 'resistance' ? dnC : upC; ctx.globalAlpha = 0.85; ctx.setLineDash([4, 3]);
            ctx.beginPath(); ctx.moveTo(xAt(i0), yOf(pAt(i0))); ctx.lineTo(xAt(i1), yOf(pAt(i1))); ctx.stroke();
            ctx.setLineDash([]); ctx.globalAlpha = 1;
        }
        // плотності зі стакану: лінія на ціні заявки, сума й час роз'їдання (стільки хвилин її їстиме середній обсяг)
        if (opts.walls && window.densFeed && !v.end) {
            ctx.font = '9px "JetBrains Mono", monospace';
            for (const wl of window.densFeed.forSymbol(sym)) {
                if (!(wl.price >= L.min && wl.price <= L.max)) continue;
                const y = Math.round(yOf(wl.price)) + 0.5, col = wl.side === 'bid' ? upC : dnC;
                ctx.strokeStyle = col; ctx.lineWidth = 2; ctx.globalAlpha = 0.9;
                ctx.beginPath(); ctx.moveTo(plotW * 0.55, y); ctx.lineTo(plotW, y); ctx.stroke();
                ctx.lineWidth = 1; ctx.globalAlpha = 1;
                const eat = wl.eatMin === null || wl.eatMin === undefined ? '' : ` · ${wl.eatMin < 1 ? '<1' : wl.eatMin < 100 ? Math.round(wl.eatMin) : '99+'} хв`;
                ctx.fillStyle = col; ctx.textAlign = 'right'; ctx.fillText(usdK(wl.usd) + eat, plotW - 2, y - 3); ctx.textAlign = 'left';
            }
        }
        // денні максимум і мінімум (24 год), якщо вони в межах видимих цін
        const row = rowBy.get(sym);
        if (opts.dayRange && row) {
            ctx.setLineDash([6, 4]); ctx.font = '9px Inter, sans-serif'; ctx.textAlign = 'left';
            for (const [p, label] of [[row.high24, 'макс 24г'], [row.low24, 'мін 24г']]) {
                if (typeof p !== 'number' || !(p >= L.min && p <= L.max)) continue;
                const y = Math.round(yOf(p)) + 0.5;
                ctx.strokeStyle = muC; ctx.beginPath(); ctx.moveTo(0, y); ctx.lineTo(plotW, y); ctx.stroke();
                ctx.fillStyle = muC; ctx.fillText(label, 4, y - 3);
            }
            ctx.setLineDash([]);
        }
        // лінія й мітка останньої видимої ціни, межі діапазону; якщо вид зсунутий в історію — мітка приглушена
        const lastC = v.end ? muC : acC;
        ctx.setLineDash([3, 3]); ctx.strokeStyle = lastC;
        ctx.beginPath(); ctx.moveTo(0, L.lastY); ctx.lineTo(plotW, L.lastY); ctx.stroke(); ctx.setLineDash([]);
        ctx.font = '10px "JetBrains Mono", monospace'; ctx.textAlign = 'left';
        ctx.fillStyle = muC;
        ctx.fillText(price(L.max), plotW + 4, 12);
        ctx.fillText(price(L.min), plotW + 4, h - volH - 4);
        ctx.fillStyle = lastC;
        ctx.fillText(price(candles[candles.length - 1].close), plotW + 4, Math.min(h - 16, Math.max(24, L.lastY + 3)));
        if (v.end) { ctx.fillStyle = muC; ctx.textAlign = 'right'; ctx.fillText('↻ двічі клікніть — до останніх', plotW - 4, h - 4); }
        // хрестик під курсором: лінії, ціна праворуч, час свічки внизу
        const hv = hover[vkOf(card)];
        if (hv && hv.x >= 0 && hv.x <= plotW && hv.y >= 0 && hv.y <= h) {
            const i = C.indexAtX(L, hv.x), it = L.items[i], c = candles[i];
            ctx.strokeStyle = muC; ctx.setLineDash([2, 3]);
            ctx.beginPath(); ctx.moveTo(Math.round(it.cx) + 0.5, 0); ctx.lineTo(Math.round(it.cx) + 0.5, h);
            ctx.moveTo(0, Math.round(hv.y) + 0.5); ctx.lineTo(plotW, Math.round(hv.y) + 0.5); ctx.stroke(); ctx.setLineDash([]);
            const p = C.priceAtY(L, hv.y);
            const boxY = Math.max(2, Math.min(h - 16, hv.y - 7));
            ctx.fillStyle = acC; ctx.fillRect(plotW + 1, boxY, LABEL_W - 2, 14);
            ctx.fillStyle = '#0B0F17'; ctx.textAlign = 'left';
            if (p !== null) ctx.fillText(price(p), plotW + 4, boxY + 10);
            if (c && Number.isFinite(c.time)) {
                const t = timeLabel(c.time, tf);
                const tw = ctx.measureText(t).width + 8;
                const tx = Math.max(0, Math.min(plotW - tw, it.cx - tw / 2));
                ctx.fillStyle = acC; ctx.fillRect(tx, h - 15, tw, 14);
                ctx.fillStyle = '#0B0F17'; ctx.fillText(t, tx + 4, h - 5);
            }
        }
    }

    // ---------- масштаб, прокрутка, хрестик ----------
    function cardOf(el) { const card = el && el.closest && el.closest('.ch-card'); return card && card.querySelector('canvas') === el ? card : null; }
    function plotPos(cv, e) { const r = cv.getBoundingClientRect(); return { x: e.clientX - r.left, y: e.clientY - r.top }; }
    function totalOf(cv) { const d = cv.closest('.ch-card').dataset.view; return d ? +d.split(',')[2] || 0 : 0; }
    function setView(card, next) {
        const v = viewOf(card), total = totalOf(card.querySelector('canvas'));
        v.bars = next.bars; v.end = next.end;
        // дійшли до найдавнішої свічки — просимо в біржі більше історії (до 1000)
        if (C.atOldest(v, total) && total < C.MAX_HISTORY) v.want = Math.min(C.MAX_HISTORY, Math.max(total * 2, v.bars + v.end + 50));
        draw(card);
    }
    function zoomAt(card, factor, x) {
        const cv = card.querySelector('canvas');
        const lay = cv._layout, total = totalOf(cv);
        if (!lay || !total) return;
        const v = viewOf(card);
        setView(card, C.zoomView(v, total, factor, lay.plotW ? x / lay.plotW : 1));
    }
    function panBy(card, dx) {
        const cv = card.querySelector('canvas');
        const lay = cv._layout, total = totalOf(cv);
        if (!lay || !total || !lay.count) return;
        const v = viewOf(card);
        setView(card, C.panView(v, total, dx / (lay.plotW / lay.count)));
    }

    function bindChartGestures(grid) {
        const pts = new Map();     // pointerId → { x, y } — пальці або миша, що зараз натиснуті
        let drag = null;           // { card, lastX, pinch: { dist, bars } }
        grid.addEventListener('wheel', e => {
            const card = cardOf(e.target); if (!card) return;
            e.preventDefault();
            const { x } = plotPos(e.target, e);
            if (Math.abs(e.deltaX) > Math.abs(e.deltaY)) panBy(card, -e.deltaX);     // горизонтальна прокрутка тачпада
            else zoomAt(card, Math.exp(Math.max(-1, Math.min(1, e.deltaY * 0.002))), x);
        }, { passive: false });
        grid.addEventListener('pointerdown', e => {
            const card = cardOf(e.target); if (!card || (e.pointerType === 'mouse' && e.button !== 0)) return;
            try { e.target.setPointerCapture(e.pointerId); } catch (err) { /* старі браузери — без захоплення */ }
            pts.set(e.pointerId, plotPos(e.target, e));
            if (pts.size === 2) {
                const [a, b] = [...pts.values()];
                drag = { card, pinch: { dist: Math.hypot(a.x - b.x, a.y - b.y) || 1 } };
            } else drag = { card, lastX: e.clientX };
            if (e.pointerType !== 'mouse') { hover[vkOf(card)] = plotPos(e.target, e); draw(card); }
            card.classList.add('ch-grab');
        });
        grid.addEventListener('pointermove', e => {
            const card = cardOf(e.target); if (!card) return;
            const pos = plotPos(e.target, e);
            if (pts.has(e.pointerId)) pts.set(e.pointerId, pos);
            if (drag && drag.card === card && drag.pinch && pts.size === 2) {
                const [a, b] = [...pts.values()];
                const dist = Math.hypot(a.x - b.x, a.y - b.y) || 1;
                zoomAt(card, drag.pinch.dist / dist, (a.x + b.x) / 2);
                drag.pinch.dist = dist;
                return;
            }
            if (drag && drag.card === card && pts.has(e.pointerId) && drag.lastX !== undefined) {
                const dx = e.clientX - drag.lastX;
                drag.lastX = e.clientX;
                if (dx) { delete hover[vkOf(card)]; panBy(card, dx); }
                return;
            }
            if (e.pointerType === 'mouse') { hover[vkOf(card)] = pos; draw(card); }
        });
        const up = e => {
            pts.delete(e.pointerId);
            if (!drag) return;
            const card = drag.card;
            if (pts.size === 1) { drag = { card, lastX: undefined }; return; }     // з двох пальців лишився один — без стрибка
            if (!pts.size) { card.classList.remove('ch-grab'); if (e.pointerType !== 'mouse') delete hover[vkOf(card)]; drag = null; draw(card); }
        };
        grid.addEventListener('pointerup', up);
        grid.addEventListener('pointercancel', up);
        grid.addEventListener('pointerout', e => {
            const card = cardOf(e.target); if (!card || pts.size || e.pointerType !== 'mouse') return;
            delete hover[vkOf(card)]; draw(card);
        });
        grid.addEventListener('dblclick', e => {
            const card = cardOf(e.target); if (!card) return;
            const v = viewOf(card);
            v.bars = barsOf(card); v.end = 0; v.want = 0;
            draw(card);
        });
    }

    function render() {
        if (!visible()) return;
        const grid = $('chGrid');
        const s = space();
        grid.style.setProperty('--ch-cols', s.cols);
        // порядок: свіжий або «заморожений» до наступного пересортування (налаштування простору)
        const now = Date.now(), oc = orderCache[st.active];
        const due = s.resort === 0 || !oc || (s.resort > 0 && now - oc.at >= s.resort * 1000);
        const ranked = C.keepOrder(C.rankRows(rows, s, st.favs), due ? null : oc.syms);
        if (due) orderCache[st.active] = { at: now, syms: ranked.map(r => r.symbol) };
        const picked = ranked.slice(0, limitNow());
        $('chResort').hidden = s.resort === 0;
        const syms = picked.map(r => r.symbol);
        $('chCount').textContent = rows.length ? `${picked.length} з ${rows.length} монет${feedSource() === 'bybit' ? ' · Bybit' : ''}${isPhone() ? ' · телефон' : ''}` : '';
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
            watchCards(grid);
        }
        const bySym = new Map(picked.map(r => [r.symbol, r]));
        const marks = C.formationMarks(window.formationSignals ? window.formationSignals() : [], s.formation, now);
        grid.querySelectorAll('.ch-card').forEach(card => {
            const r = bySym.get(card.dataset.sym);
            if (r) fillStats(card, r);
            const m = marks.get(card.dataset.sym), badge = card.querySelector('[data-badge]');
            card.classList.toggle('ch-form', !!m);
            if (badge) { badge.hidden = !m; badge.textContent = m ? `${C.FORMATIONS[m.type]}${m.side === 'long' ? ' ↑' : m.side === 'short' ? ' ↓' : ''}` : ''; }
            drawIfSeen(card);
        });
    }

    // ---------- малюємо лише картки на екрані ----------
    // Картка поза екраном не перемальовується щосекунди й не тягне свічки з біржі; щойно її прокрутили в екран —
    // малюється з актуальними даними. Без IntersectionObserver (старі браузери) малюємо все, як раніше.
    const seen = new WeakMap();      // картка → true (на екрані) / false (поза ним)
    let io = null;
    function watchCards(grid) {
        if (typeof IntersectionObserver !== 'function') return;
        if (!io) io = new IntersectionObserver(entries => {
            for (const e of entries) {
                const was = seen.get(e.target);
                seen.set(e.target, e.isIntersecting);
                if (e.isIntersecting && (was === false || e.target.dataset.stale)) { delete e.target.dataset.stale; draw(e.target); }
            }
        }, { rootMargin: '200px 0px' });
        io.disconnect();
        grid.querySelectorAll('.ch-card').forEach(card => io.observe(card));
    }
    function onScreen(card) {
        const v = seen.get(card);
        if (v !== undefined) return v;
        // ще без відповіді спостерігача: оцінюємо за положенням (із запасом 200 px, як у спостерігача)
        const r = card.getBoundingClientRect(), vh = window.innerHeight || document.documentElement.clientHeight;
        return r.bottom >= -200 && r.top <= vh + 200;
    }
    function drawIfSeen(card) {
        if (onScreen(card)) draw(card);
        else card.dataset.stale = '1';
    }

    function rebuild() { shown = []; renderSpaces(); renderControls(); render(); }

    function bind() {
        $('chSpaces').addEventListener('click', e => {
            const b = e.target.closest('button');
            if (!b) return;
            if (b.hasAttribute('data-space-add')) {
                // новий простір — через майстер, з налаштувань поточного як основи
                if (window.openSpaceWizard) {
                    window.openSpaceWizard({ ...space(), name: '' }, { title: 'Новий робочий простір' }).then(next => applySpace(next, true));
                    return;
                }
                st = C.addSpace(st, '');
            } else st.active = +b.dataset.space;
            save(); rebuild();
        });
        $('chDel').addEventListener('click', () => {
            if (st.spaces.length <= 1) return;
            if (!confirm(`Видалити робочий простір «${space().name}»?`)) return;
            st = C.removeSpace(st, st.active);
            for (const k of Object.keys(orderCache)) delete orderCache[k];     // номери просторів зсунулися
            save(); rebuild();
        });
        $('chName').addEventListener('change', e => { setSpace({ name: e.target.value }); renderSpaces(); });
        $('chSort').addEventListener('change', e => {
            const v = e.target.value;           // головне правило; додаткові з майстра лишаються
            setSpace({ sort: v, sorts: [v, ...space().sorts.slice(1).filter(k => k !== v)] }); render();
        });
        $('chEdit').addEventListener('click', () => {
            if (window.openSpaceWizard) window.openSpaceWizard(space(), { title: `Простір «${space().name}»` }).then(next => applySpace(next, false));
        });
        $('chResort').addEventListener('click', () => { delete orderCache[st.active]; render(); });
        $('chLimit').addEventListener('change', e => {
            const n = +e.target.value;
            if (isPhone()) { phoneLimit = n; try { localStorage.setItem(PHONE_KEY, String(n)); } catch (err) { /* без збереження */ } }
            else setSpace({ limit: n });
            render();
        });
        if (phoneMq) {
            const onMq = () => { renderControls(); render(); };     // перейшли між телефоном і широким екраном (поворот, вікно)
            if (phoneMq.addEventListener) phoneMq.addEventListener('change', onMq); else if (phoneMq.addListener) phoneMq.addListener(onMq);
        }
        $('chBars').addEventListener('change', e => { setSpace({ bars: +e.target.value }); for (const k of Object.keys(views)) delete views[k]; render(); });
        $('chTf').addEventListener('click', e => {
            const b = e.target.closest('[data-tf]'); if (!b) return;
            setSpace({ tf: b.dataset.tf });
            for (const k of Object.keys(cardTf)) delete cardTf[k];
            for (const k of Object.keys(views)) delete views[k];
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
            if (e.target.closest('[data-coin]') && window.openCoin) { window.openCoin(sym); return; }
            if (e.target.closest('[data-open]') && window.openFuturesChart) window.openFuturesChart(sym);
        });

        bindChartGestures($('chGrid'));
        window.addEventListener('scope:rows', e => { rows = Array.isArray(e.detail) ? e.detail : []; for (const r of rows) rowBy.set(r.symbol, r); render(); });
        let rt = null;
        window.addEventListener('resize', () => { clearTimeout(rt); rt = setTimeout(() => { if (visible()) $('chGrid').querySelectorAll('.ch-card').forEach(drawIfSeen); }, 150); });
    }

    function start() {
        if (!$('view-charts')) return;
        if (window.liveFeed && window.liveFeed.getRows) rows = window.liveFeed.getRows();
        for (const r of rows) rowBy.set(r.symbol, r);
        bind();
        renderSpaces(); renderControls();
        // Ті самі інтерактивні графіки для інших вкладок («Монети»): картка .ch-card з data-sym і полотном
        window.ScopeCharts = { draw, bindGestures: bindChartGestures, row: sym => rowBy.get(sym), provide: (name, fn) => providers.set(name, fn) };
        // перемалювати відкриті графіки без перебудови сітки (нові плотності тощо)
        window.redrawCharts = () => {
            if (visible()) $('chGrid').querySelectorAll('.ch-card').forEach(drawIfSeen);
            const co = $('coCharts');
            if (co && !co.closest('.hidden')) co.querySelectorAll('.ch-card').forEach(draw);
        };
        window.renderCharts = () => { if (window.liveFeed && window.liveFeed.getRows && !rows.length) rows = window.liveFeed.getRows(); shown = []; render(); };
        window.renderCharts();      // вкладку могли відкрити посиланням …/#charts ще до цього скрипта (nav.js)
    }

    window.addEventListener('DOMContentLoaded', start);
})();
