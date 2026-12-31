// Вкладка «Монети»: великий графік вибраної монети (той самий інтерактивний графік, що й у сітці «Графіків»:
// масштаб, прокрутка, хрестик) і поруч список монет потоку з метриками й підсвіткою за порогами.
// Пробіл / ↓ — наступна монета, ↑ — попередня, Alt+1…6 — таймфрейм, S — знімок графіка. Режим «4 графіки» — 1m, 5m, 15m, 4h однієї монети.
// Під графіком — відкритий інтерес з біржі (Binance Futures, при збої — Bybit). Логіка — coins-core.js.
(function () {
    'use strict';

    const K = window.CoinsCore;
    const STORE_KEY = 'okavo_scope_coins_v1';
    const OI_TTL = 60e3;
    let st = load();
    let tool = '';            // інструмент малювання на великому графіку: hline / trend / alert (до першого натискання)
    let rows = [];                   // рядки потоку разом з вибраними додатковими метриками
    const setRows = list => { rows = visible() ? window.CoinsMetrics.extend(list, s => window.liveFeed.getCandles(s), st.cols) : list; };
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
            case 'dist':
            case 'natr': return v === null || v === undefined ? '—' : v.toFixed(2) + '%';
            case 'x': return v === null || v === undefined ? '—' : '×' + v.toFixed(1);
            case 'count': return count(v);
            case 'part':
            case 'corr': return v === null || v === undefined ? '—' : Math.round(v) + '%';
            case 'int': return v === null || v === undefined ? '—' : String(Math.round(v));
            case 'signInt': return v === null || v === undefined ? '—' : (Math.round(v) > 0 ? '+' : '') + Math.round(v);
            case 'num2': return v === null || v === undefined ? '—' : v.toFixed(2);
            case 'usdSign': return v === null || v === undefined ? '—' : (v < 0 ? '−' : '+') + usd(Math.abs(v));
            case 'fund': return v === null || v === undefined ? '—' : (v * 100).toFixed(4) + '%';
            default: return String(v);
        }
    }
    const SIGNED = ['pct', 'signInt', 'usdSign'];
    const tone = (r, col) => SIGNED.includes(col.fmt) && typeof r[col.key] === 'number' ? (r[col.key] >= 0 ? 'lv-up' : 'lv-dn') : '';

    // ---------- графіки ----------
    const OPTS = JSON.stringify({ showVol: true, dayRange: true, ema: [], levels: true, trends: true, walls: true, minTouches: 3 });
    // На секундах авторівні зливаються в один (їх допуск — частки відсотка), тож їх не малюємо
    const SEC_OPTS = JSON.stringify({ ...JSON.parse(OPTS), dayRange: false, levels: false, trends: false });
    const isSec = tf => K.SEC_TFS.includes(tf);
    function cardHtml(tf, big) {
        return `<article class="ch-card co-card" data-sym="${esc(st.sym)}" data-tf="${tf}" data-vk="coins|${tf}${big ? '' : '|q'}" data-bars="${big ? 200 : 120}" data-opts='${isSec(tf) ? SEC_OPTS : OPTS}'${isSec(tf) ? ' data-feed="seconds"' : ''} data-draw="1"${big && tool ? ` data-tool="${tool}"` : ''}>
  ${big ? '' : `<header class="ch-head"><span class="lv-mu">${tf}</span></header>`}
  <canvas class="ch-canvas${big ? ' co-big' : ''}${big && hasPanes() ? ' co-has-panes' : ''}" role="img" aria-label="Графік ${esc(st.sym.replace(/USDT$/, ''))} ${tf}: колесо або щипок — масштаб, перетягування — прокрутка, подвійний клік — до останніх свічок"></canvas>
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
        syncSeconds();
        if (window.myTrades) window.myTrades.load(st.sym);
        if (window.ScopeCharts) box.querySelectorAll('.ch-card').forEach(c => window.ScopeCharts.draw(c));
    }

    // ---------- секундні свічки (seconds.js): потік угод лише поки відкрито цей графік ----------
    const SEC_REDRAW = 500;
    let secDirty = false, secTimer = null;
    const seconds = window.SecondsFeed ? window.SecondsFeed.createSeconds({ onChange: () => { secDirty = true; } }) : null;
    const secWanted = () => !!seconds && visible() && !document.hidden && !st.quad && isSec(st.tf);
    function syncSeconds() {
        const on = secWanted();
        $('coSecNote').hidden = st.quad || !isSec(st.tf);
        if (!on) { if (seconds) seconds.stop(); clearInterval(secTimer); secTimer = null; return; }
        seconds.watch(st.sym, feedSource());
        renderSecNote();
        if (!secTimer) secTimer = setInterval(() => {
            if (!secWanted()) { syncSeconds(); return; }
            if (!secDirty) return;
            secDirty = false;
            renderSecNote();
            const card = bigCard();
            if (card && window.ScopeCharts) window.ScopeCharts.draw(card);
        }, SEC_REDRAW);
    }
    function renderSecNote() {
        const { status, minutes } = seconds.info();
        const have = minutes >= 1 ? `Зараз є ${Math.floor(minutes)} хв історії, далі графік росте сам (до години). ` : '';
        $('coSecNote').textContent = status === 'loading' ? 'Завантажую угоди…'
            : status === 'error' ? 'Біржа не відповідає, пробую ще раз…'
            : `${have}Секундні свічки складаються з угод, поки відкрито цей графік${status === 'nohistory' ? '; минулі угоди біржа не віддала' : ''}.`;
    }

    // ---------- шапка монети ----------
    function renderHead() {
        const r = rows.find(x => x.symbol === st.sym);
        $('coSym').textContent = st.sym.replace(/USDT$/, '') + '/USDT';
        $('coTf').innerHTML = K.TFS.map(t => `<button type="button" class="ch-chip${!st.quad && t === st.tf ? ' ch-on' : ''}" data-tf="${t}" aria-pressed="${!st.quad && t === st.tf}"${K.HOT_TFS.includes(t) ? ` title="Alt+${K.HOT_TFS.indexOf(t) + 1}"` : ''}>${t}</button>`).join('')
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
        ctx.font = '11px "IBM Plex Sans", sans-serif'; ctx.fillStyle = muC; ctx.textAlign = 'left';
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
        ctx.fillStyle = muC; ctx.font = '10px "IBM Plex Mono", monospace';
        ctx.fillText(usd(max), plotW + 4, 12); ctx.fillText(usd(min), plotW + 4, h - 4);
        const ch = K.oiChange(points);
        $('coOiInfo').textContent = `${usd(points[points.length - 1].value)}${ch === null ? '' : ` · ${ch >= 0 ? '+' : ''}${ch.toFixed(2)}% за показаний період`}${feedSource() === 'bybit' ? ' · Bybit, приблизно' : ''}`;
    }

    // ---------- список ----------
    function renderList() {
        const sorted = K.filterList(K.sortList(rows, st.sortKey, st.sortDir), $('coSearch').value);
        listed = sorted.map(r => r.symbol);
        const cols = K.colsOf(st.cols);
        const arrow = k => (st.sortKey === k ? (st.sortDir === 'asc' ? ' ↑' : ' ↓') : '');
        $('coHead').innerHTML = `<tr><th scope="col"><button type="button" data-sort="symbol">Монета${arrow('symbol')}</button></th>${cols.map(c => `<th scope="col"${c.hint ? ` title="${esc(c.hint)}"` : ''}><button type="button" data-sort="${c.key}">${c.label}${arrow(c.key)}</button></th>`).join('')}</tr>`;
        $('coBody').innerHTML = sorted.map(r => `<tr data-sym="${esc(r.symbol)}" tabindex="0"${r.symbol === st.sym ? ' class="co-on" aria-selected="true"' : ''}>
  <th scope="row">${esc(r.symbol.replace(/USDT$/, ''))}</th>${cols.map(c => `<td class="${tone(r, c)}${K.hot(r, c.key, st.thresholds) ? ' lv-hot' : ''}">${esc(cell(r, c))}</td>`).join('')}</tr>`).join('')
            || `<tr><td colspan="${cols.length + 1}" class="lv-mu">${rows.length ? 'Жодна монета не підходить під пошук.' : 'Чекаю дані з біржі…'}</td></tr>`;
    }

    function render() {
        if (!visible()) return;
        renderHead(); renderList(); renderCharts(); drawOi(); renderDrawBar();
    }

    // ---------- інструменти графіка: лінія, трендова, алерт з графіка, скасувати, очистити, автошкала ----------
    const TOOLS = { hline: '─ Лінія', trend: '╱ Тренд', alert: '🔔 Алерт' };
    const HINTS = { hline: 'Торкніться графіка на потрібній ціні.', trend: 'Торкніться двох точок: початку й напрямку лінії.', alert: 'Торкніться ціни, на яку поставити алерт.' };
    function bigCard() { return st.quad ? null : $('coCharts').querySelector('.ch-card'); }
    function setTool(t) {
        tool = t;
        const card = bigCard();
        if (card) { if (tool) card.dataset.tool = tool; else { delete card.dataset.tool; delete card._pending; } if (window.ScopeCharts) window.ScopeCharts.draw(card); }
        renderDrawBar();
    }
    // Остання намальована трендова лінія монети — для алерту «🔔 На лінію»
    const lastTrend = () => (window.ScopeCharts ? window.ScopeCharts.drawings.get(st.sym).filter(d => d.type === 't').pop() : null);
    function renderDrawBar() {
        const bar = $('coDraw'); if (!bar) return;
        const n = window.ScopeCharts ? window.ScopeCharts.drawings.get(st.sym).length : 0;
        bar.hidden = st.quad;
        bar.innerHTML = Object.entries(TOOLS).map(([k, v]) => `<button type="button" class="ch-chip${tool === k ? ' ch-on' : ''}" data-tool="${k}" aria-pressed="${tool === k}">${v}</button>`).join('')
            + `<button type="button" class="ch-chip" data-act="tralert"${lastTrend() ? '' : ' disabled'} title="Алерт, коли ціна перетне останню намальовану трендову лінію">🔔 На лінію</button>`
            + `<button type="button" class="ch-chip" data-act="undo"${n ? '' : ' disabled'} title="Прибрати останню лінію">↶</button>`
            + `<button type="button" class="ch-chip" data-act="clear"${n ? '' : ' disabled'} title="Прибрати всі лінії цієї монети">🗑</button>`
            + `<button type="button" class="ch-chip" data-act="auto" title="Автомасштаб шкали ціни">A</button>`
            + `<button type="button" class="ch-chip${indOpen ? ' ch-on' : ''}" data-act="ind" aria-expanded="${indOpen}" aria-controls="coInd">ƒ Індикатори${indCount() ? ' · ' + indCount() : ''}</button>`
            + '<button type="button" class="ch-chip" data-act="shot" title="Зберегти знімок графіка (клавіша S)">📷 Знімок</button>'
            + (window.scopeAi && window.scopeAi.can(st.tf) && !st.quad ? '<button type="button" class="ch-chip" data-act="ai" title="ШІ пояснить графік простими словами">🧠 Розбір ШІ</button>' : '')
            + (window.myTrades ? `<button type="button" class="ch-chip${window.myTrades.isOn() ? ' ch-on' : ''}" data-act="mine" aria-pressed="${window.myTrades.isOn()}" title="Угоди бота Scope (трикутники) і решта ордерів вашого демо-рахунку Bybit — ручні й ботів Pilot (кружки)">⇅ Мої угоди</button>` : '')
            + (tool ? `<span class="lv-mu co-hint">${HINTS[tool]}</span>` : window.myTrades && window.myTrades.note(st.sym) ? `<span class="lv-mu co-hint">${esc(window.myTrades.note(st.sym))}</span>` : '');
        renderIndPanel();
    }

    // ---------- індикатори графіка монети: ввімкнути й задати періоди (рахує indicators-core.js, малює charts.js) ----------
    let indOpen = false;
    const PARAM_LBL = { period: 'період', mult: 'σ', fast: 'швидка', slow: 'повільна', signal: 'сигнал' };
    function indCount() {
        const S = window.ScopeCharts, I = window.IndicatorsCore;
        if (!S || !S.indicators || !I) return 0;
        const s = S.indicators.get();
        return I.ORDER.filter(id => s[id].on).length;
    }
    function renderIndPanel() {
        const box = $('coInd'), S = window.ScopeCharts, I = window.IndicatorsCore;
        if (!box) return;
        box.hidden = !indOpen || st.quad || !S || !S.indicators || !I;
        if (box.hidden) return;
        const s = S.indicators.get(), panes = I.activePanes(s).length;
        const row = id => {
            const d = I.DEFS[id], it = s[id];
            const full = d.kind === 'pane' && !it.on && panes >= I.MAX_PANES;
            const inputs = Object.entries(d.params).map(([k, [, min, max]]) =>
                `<label class="co-ind-p">${PARAM_LBL[k] || k}<input type="number" inputmode="decimal" data-ind="${id}" data-k="${k}" min="${min}" max="${max}" step="${k === 'mult' ? 0.1 : 1}" value="${it[k]}"></label>`).join('');
            return `<div class="co-ind-row"><label class="co-ind-on"><input type="checkbox" data-ind="${id}" data-k="on"${it.on ? ' checked' : ''}${full ? ' disabled' : ''}> ${d.name}</label>${inputs}</div>`;
        };
        const own = id => {
            const it = s[id], err = it.text.trim() ? window.FormulaCore.check(it.text) : '';
            const full = !it.on && it.where === 'pane' && panes >= I.MAX_PANES;
            return `<div class="co-ind-row"><label class="co-ind-on"><input type="checkbox" data-ind="${id}" data-k="on"${it.on ? ' checked' : ''}${full ? ' disabled' : ''}> ${I.DEFS[id].name}</label>
<input class="co-ind-f" type="text" data-ind="${id}" data-k="text" maxlength="${window.FormulaCore.MAX_TEXT}" autocomplete="off" autocapitalize="off" spellcheck="false" placeholder="ema(close, 9) - ema(close, 21)" aria-label="${I.DEFS[id].name}" value="${esc(it.text)}">
<select data-ind="${id}" data-k="where" aria-label="Де малювати"><option value="pane"${it.where === 'pane' ? ' selected' : ''}>панель</option><option value="overlay"${it.where === 'overlay' ? ' selected' : ''}>на графіку</option></select>${it.text.trim() && !err ? `<button type="button" class="ch-chip" data-act="indcode" data-id="${id}">Код</button>` : ''}${err ? `<span class="co-ind-err" role="alert">${esc(err)}</span>` : ''}</div>`;
        };
        box.innerHTML = `<p class="co-ind-cap">На графіку</p>${I.ORDER.filter(id => I.DEFS[id].kind === 'overlay').map(row).join('')}
<p class="co-ind-cap">Панелі під графіком <span class="lv-mu">(до ${I.MAX_PANES})</span></p>${I.ORDER.filter(id => I.DEFS[id].kind === 'pane').map(row).join('')}
<p class="co-ind-cap">Свої формули</p><div class="co-ind-row"><select id="coIndTpl" aria-label="Готовий індикатор"><option value="">Готові індикатори (${window.FormulaLib.TEMPLATES.length})…</option>${window.FormulaLib.TEMPLATES.map((t, i) => `<option value="${i}">${esc(t.name)}</option>`).join('')}</select>
<input class="co-ind-f" id="coIndCode" type="text" maxlength="230" autocomplete="off" autocapitalize="off" spellcheck="false" placeholder="Вставте код індикатора" aria-label="Код індикатора"><button type="button" class="ch-chip" data-act="indadd">Додати</button></div>
<p class="co-ind-msg" role="status">${esc(indMsg)}</p>${own1st(I, s).map(own).join('')}
<details class="co-ind-help"><summary>Як писати формулу</summary><p>Ряди: ${window.FormulaCore.SERIES.join(', ')}. Дії: + − * / &gt; &lt; і дужки (порівняння дає 1 або 0).</p>
<p>Функції з періодом: sma, ema, wma, rsi, highest, lowest, stdev, prev, change — наприклад rsi(close, 14); atr(14); vwap(); abs(x), sqrt(x), max(a, b), min(a, b).</p>
<p>Ще: sum(x, n) — сума; roc(x, n) — зміна у %; crossup(a, b) і crossdown(a, b) — момент перетину; when(умова, a, b); cci(20), adx(14), mfi(14), stoch(14), obv(), delta().</p>
<p>Приклади: (close - sma(close, 50)) / sma(close, 50) * 100 — відхилення від середньої, %; volume / sma(volume, 20) — сплеск обсягу; highest(high, 20) — на графіку.</p></details>`;
    }
    // порожні формули не займають місця: показуємо заповнені й одну вільну
    let indMsg = '';
    function own1st(I, s) {
        const ids = I.ORDER.filter(id => I.DEFS[id].kind === 'own'), free = ids.find(id => !s[id].text.trim());
        return ids.filter(id => s[id].text.trim() || id === free);
    }
    function addInd(raw) {
        const S = window.ScopeCharts, I = window.IndicatorsCore, s = JSON.parse(JSON.stringify(S.indicators.get()));
        const id = I.ORDER.find(k => I.DEFS[k].kind === 'own' && !s[k].text.trim());
        try {
            if (!id) throw new Error('усі формули зайняті: зітріть одну');
            const it = raw.text ? raw : window.FormulaLib.decode(raw), full = it.where === 'pane' && I.activePanes(s).length >= I.MAX_PANES;
            s[id] = { on: !full, text: it.text, where: it.where };
            S.indicators.set(s);
            indMsg = `${I.DEFS[id].name}: додано${full ? ', але не ввімкнено — дві панелі вже зайняті' : ''}.`;
        } catch (e) { indMsg = 'Не додано: ' + e.message + '.'; }
        redrawInd();
    }
    function showIndCode(id) {
        const code = window.FormulaLib.encode(window.ScopeCharts.indicators.get()[id]);
        indMsg = 'Код індикатора — у полі «Вставте код»; скопіюйте й надішліть.';
        renderIndPanel(); $('coIndCode').value = code; $('coIndCode').select();
        if (navigator.clipboard) navigator.clipboard.writeText(code).then(() => { const m = $('coInd').querySelector('.co-ind-msg'); if (m) m.textContent = indMsg = 'Код індикатора скопійовано.'; }, () => {});
    }
    function onIndChange(e) {
        const el = e.target, S = window.ScopeCharts;
        if (el.id === 'coIndTpl') { if (el.value !== '') addInd(window.FormulaLib.TEMPLATES[+el.value]); return; }
        if (!el.dataset || !el.dataset.ind || !S) return;
        const s = JSON.parse(JSON.stringify(S.indicators.get()));
        s[el.dataset.ind][el.dataset.k] = el.dataset.k === 'on' ? el.checked : ['text', 'where'].includes(el.dataset.k) ? el.value : Number(el.value);
        S.indicators.set(s); indMsg = '';
        redrawInd(el.dataset.k === 'on' || e.type === 'change');
    }
    function redrawInd(bar = true) {
        const S = window.ScopeCharts, card = bigCard();
        if (card) S.draw(card);
        // розкладка панелей могла змінитися (галочки «до 2 панелей»); поле, у якому вводять число, не перемальовуємо
        if (bar) renderDrawBar();
        const cv = card && card.querySelector('canvas');
        if (cv && cv.classList.contains('co-has-panes') !== hasPanes()) { cv.classList.toggle('co-has-panes', hasPanes()); S.draw(card); }
    }
    function hasPanes() {
        const S = window.ScopeCharts, I = window.IndicatorsCore;
        return !!(S && S.indicators && I && I.activePanes(S.indicators.get()).length);
    }

    function select(sym) {
        if (!sym || sym === st.sym) return;
        st.sym = sym; save(); render();
        const tr = $('coBody').querySelector(`tr[data-sym="${sym}"]`);
        if (tr && tr.scrollIntoView) tr.scrollIntoView({ block: 'nearest' });
    }

    // ---------- вибір колонок ----------
    function renderCols() {
        const groups = [...new Set(K.ALL_COLS.map(c => c.group))];
        $('coColsCount').textContent = `${st.cols.length} з ${K.ALL_COLS.length}`;
        $('coCols').innerHTML = `<div class="ch-group"><button type="button" class="ch-chip" data-cols="base">Основні</button><button type="button" class="ch-chip" data-cols="all">Усі</button></div>`
            + groups.map(g => `<fieldset class="co-cols-g"><legend>${esc(g)}</legend>${K.ALL_COLS.filter(c => c.group === g).map(c =>
                `<label class="ch-check"${c.hint ? ` title="${esc(c.hint)}"` : ''}><input type="checkbox" data-col="${c.key}"${st.cols.includes(c.key) ? ' checked' : ''}> ${esc(c.label)}</label>`).join('')}</fieldset>`).join('');
    }
    function setCols(keys) {
        st = K.normalizeState({ ...st, cols: keys });
        save(); renderCols();
        if (window.liveFeed && window.liveFeed.getRows) setRows(window.liveFeed.getRows());
        renderList();
    }

    // ---------- знімок графіка: усе, що видно на полотнах, з підписом монети й часу → файл PNG ----------
    function chartImage() {
        const list = [...$('coCharts').querySelectorAll('canvas')].filter(c => c.width && c.height);
        if (!list.length) return null;
        const dpr = window.devicePixelRatio || 1, gap = Math.round(8 * dpr), head = Math.round(34 * dpr);
        const perRow = list.length > 1 ? 2 : 1, cw = Math.max(...list.map(c => c.width)), ch = Math.max(...list.map(c => c.height));
        const out = document.createElement('canvas');
        out.width = perRow * cw + (perRow + 1) * gap;
        out.height = head + Math.ceil(list.length / perRow) * (ch + gap);
        const ctx = out.getContext('2d'), css = getComputedStyle(document.documentElement);
        ctx.fillStyle = css.getPropertyValue('--bg').trim() || '#0B0F17'; ctx.fillRect(0, 0, out.width, out.height);
        ctx.fillStyle = css.getPropertyValue('--tx').trim() || '#E6E9F0'; ctx.font = `600 ${Math.round(14 * dpr)}px "IBM Plex Sans", sans-serif`; ctx.textBaseline = 'middle';
        ctx.fillText(`${st.sym.replace(/USDT$/, '')}/USDT · ${st.quad ? K.QUAD.join(', ') : st.tf} · ${new Date().toLocaleString('uk-UA', { dateStyle: 'short', timeStyle: 'short' })} · Okavo Scope`, gap, head / 2);
        list.forEach((c, i) => ctx.drawImage(c, gap + (i % perRow) * (cw + gap), head + Math.floor(i / perRow) * (ch + gap)));
        return out;
    }
    function saveShot() {
        const img = chartImage();
        if (!img) return;
        img.toBlob(blob => {
            if (!blob) return;
            const a = document.createElement('a'), url = URL.createObjectURL(blob);
            a.href = url; a.download = `${st.sym}-${st.quad ? '4tf' : st.tf}-${new Date().toISOString().slice(0, 16).replace(/[:T]/g, '-')}.png`;
            document.body.appendChild(a); a.click(); a.remove();
            setTimeout(() => URL.revokeObjectURL(url), 10000);
        }, 'image/png');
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
        $('coCols').addEventListener('change', e => { const k = e.target.dataset.col; if (k) setCols(K.toggleCol(st.cols, k, e.target.checked)); });
        $('coCols').addEventListener('click', e => {
            const b = e.target.closest('[data-cols]');
            if (b) setCols(b.dataset.cols === 'all' ? K.ALL_COLS.map(c => c.key) : K.DEFAULT_COLS);
        });
        $('coOiOn').checked = st.showOi;
        $('coOiOn').addEventListener('change', e => { st.showOi = e.target.checked; save(); drawOi(); });
        // клавіатура: лише коли вкладка відкрита й фокус не в полі вводу
        document.addEventListener('keydown', e => {
            if (!visible() || e.defaultPrevented) return;
            const t = e.target;
            if (t && (t.isContentEditable || /^(INPUT|SELECT|TEXTAREA|BUTTON)$/.test(t.tagName))) return;
            if (document.querySelector('dialog[open]')) return;
            const a = K.keyAction(e);
            if (!a) return;
            e.preventDefault();
            if (a.kind === 'shot') { saveShot(); return; }
            if (a.kind === 'tf') { st.tf = a.tf; st.quad = false; save(); render(); return; }
            select(K.nextSym(listed.map(symbol => ({ symbol })), st.sym, a.kind === 'next' ? 1 : -1));
        });
        if (window.ScopeCharts) window.ScopeCharts.bindGestures($('coCharts'));
        if (window.ScopeCharts && seconds) window.ScopeCharts.provide('seconds', () => seconds.candles(st.tf));
        document.addEventListener('visibilitychange', () => { if (visible()) syncSeconds(); });
        $('coDraw').addEventListener('click', e => {
            const b = e.target.closest('button'); if (!b) return;
            if (b.dataset.tool) { setTool(tool === b.dataset.tool ? '' : b.dataset.tool); return; }
            const card = bigCard(), S = window.ScopeCharts;
            if (!S) return;
            if (b.dataset.act === 'tralert') { if (lastTrend() && window.prefillTrendAlert) window.prefillTrendAlert({ symbol: st.sym, line: lastTrend() }); return; }
            if (b.dataset.act === 'undo') S.drawings.undo(st.sym);
            if (b.dataset.act === 'clear' && confirm(`Прибрати всі лінії ${st.sym.replace(/USDT$/, '')}?`)) S.drawings.clear(st.sym);
            if (b.dataset.act === 'auto' && card) S.autoScale(card);
            if (b.dataset.act === 'shot') { saveShot(); return; }
            if (b.dataset.act === 'ai') { window.scopeAi.open({ symbol: st.sym, tf: st.tf }); return; }
            if (b.dataset.act === 'mine') { window.myTrades.toggle(st.sym); return; }
            if (b.dataset.act === 'ind') indOpen = !indOpen;
            if (card) S.draw(card);
            renderDrawBar();
        });
        $('coInd').addEventListener('change', onIndChange);
        $('coInd').addEventListener('click', e => {
            const b = e.target.closest('[data-act]');
            if (!b) return;
            if (b.dataset.act === 'indadd') addInd($('coIndCode').value); else if (b.dataset.act === 'indcode') showIndCode(b.dataset.id);
        });
        $('coCharts').addEventListener('scope:tool-done', () => { tool = ''; const c = bigCard(); if (c) delete c.dataset.tool; renderDrawBar(); });
        window.addEventListener('scope:rows', e => { setRows(Array.isArray(e.detail) ? e.detail : []); render(); });
        window.addEventListener('scope:my-trades', () => { if (visible()) { renderCharts(); renderDrawBar(); } });
        let rt = null;
        window.addEventListener('resize', () => { clearTimeout(rt); rt = setTimeout(() => { if (visible()) { renderCharts(); drawOi(); } }, 150); });
    }

    function start() {
        if (!$('view-coins')) return;
        if (window.liveFeed && window.liveFeed.getRows) setRows(window.liveFeed.getRows());
        renderThresholds(); renderCols();
        bind();
        // відкрити монету з будь-якої вкладки: «Монети» з цією монетою
        window.openCoin = sym => {
            if (/^[A-Z0-9]{2,20}USDT$/.test(sym)) { st.sym = sym; save(); }
            window.openTab('coins', $('nav-coins'));
        };
        window.coinsSymbol = () => st.sym;      // плотності опитують цю монету частіше (dens.js)
        window.renderCoins = () => { if (window.liveFeed && window.liveFeed.getRows) setRows(window.liveFeed.getRows()); $('coCharts').dataset.k = ''; render(); };
        if (visible()) window.renderCoins();
    }

    window.addEventListener('DOMContentLoaded', start);
})();
