// Вкладка «Графіки»: сітка власних міні-графіків монет Binance Futures, відсортованих за правилом робочого простору.
// Дані — той самий потік, що й у «Скринері» (feed.js через live.js: подія scope:rows і window.liveFeed.getCandles;
// коли Binance не відповідає — запасне джерело Bybit). Свічки від 1h і старші, а також давнішу історію 1m–15m
// картка дочитує з REST тієї самої біржі.
// Картки інтерактивні: колесо миші й щипок двома пальцями — масштаб, перетягування — прокрутка історії,
// подвійний клік — назад до останніх свічок, під курсором — хрестик з ціною й часом.
// Логіка відбору, свічок і розкладки — у charts-core.js (чисті функції, tests/charts-core.test.js).
(function () {
    'use strict';

    const C = window.ChartsCore;
    const STORE_KEY = 'okavo_scope_charts_v1';
    const PHONE_KEY = 'okavo_scope_charts_phone_limit';   // скільки карток показувати на телефоні (окремо від простору)
    const PHONE_DEFAULT = 9;      // з 17.12.2026: картки поза екраном не малюються, тож 9 телефон тягне легко
    let st = load();
    let phoneLimit = loadPhoneLimit();
    let rows = [];
    let shown = [];          // символи, що зараз у сітці (порядок)
    const rowBy = new Map(); // монета → останній рядок метрик (для денних максимуму й мінімуму на графіку)
    const orderCache = {};   // номер простору → { at, syms } — порядок до наступного пересортування
    const cardTf = {};       // таймфрейм окремої картки (поверх таймфрейму простору), лише до перезавантаження
    const hist = new Map();  // «джерело|монета|tf» → { at, candles, pending, failed, limit } — свічки з REST
    const HTF_TTL = { '1h': 60e3, '2h': 120e3, '4h': 180e3, '6h': 240e3, '12h': 300e3, '1d': 300e3, '1w': 900e3, '1M': 900e3 };
    const LTF_TTL = 300e3;   // історія 1m–15m потрібна лише для давньої частини графіка: свіже дає потік
    const views = {};        // монета → { tf, bars, end, want } — масштаб і прокрутка картки, лише до перезавантаження
    const hover = {};
    const startedAt = Date.now();
    const NO_DATA_MS = 20e3;     // стільки чекаємо перших даних, перш ніж сказати, що біржі не відповідають        // монета → { x, y } — хрестик під курсором
    let syncT = null;        // спільний хрестик (⌖): { t — час свічки під курсором, src — картка під курсором }
    let syncRaf = 0;
    function syncHover(card, pos) {
        if (!st.crossSync || !card.closest('#chGrid')) return;
        const cv = card.querySelector('canvas'), lay = cv && cv._layout;
        const t = pos && lay && lay.L && lay.L.items.length ? C.timeAtX(cv._candles, pos.x, lay.L.step) : null;
        syncT = t === null ? null : { t, src: card };
        if (syncRaf) return;
        syncRaf = requestAnimationFrame(() => { syncRaf = 0; $('chGrid').querySelectorAll('.ch-card').forEach(c => { if (c !== card && onScreen(c)) draw(c); }); });
    }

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
    // Простори як вкладки (на телефоні — список в аркуші): назва, правило й таймфрейм; у вибраного — змінити, копія, видалити
    // Під назвою простору — біржа й ринок, як «ФЬЮЧ» у Digash
    const marketLabel = () => (feedSource() === 'bybit' ? 'Bybit' : 'Binance') + ' · ф\'ючерси';
    function renderSpaces() {
        const one = st.spaces.length <= 1, full = st.spaces.length >= C.MAX_SPACES;
        $('chSpaces').innerHTML = st.spaces.map((sp, i) => {
            const on = i === st.active, lk = sp.locked;
            // у вибраного простору, як у Digash: замок, копія, змінити, видалити (замкнений не змінюється й не видаляється)
            return `<span class="ch-sp-item${on ? ' is-on' : ''}"><button type="button" class="ch-space${on ? ' ch-on' : ''}" data-space="${i}" aria-pressed="${on}">${lk ? '<span class="ch-lock" aria-hidden="true">🔒</span>' : ''}${esc(sp.name)}<small class="ch-sp-sub">${esc(marketLabel())}</small></button>`
                + (on ? `<span class="ch-sp-acts"><button type="button" class="ch-sp-act${lk ? ' ch-on' : ''}" data-sp-lock="${i}" aria-pressed="${lk}" title="${lk ? 'Відімкнути простір' : 'Замкнути простір від змін'}" aria-label="${lk ? 'Відімкнути' : 'Замкнути'} простір «${esc(sp.name)}»">${lk ? '🔒' : '🔓'}</button>`
                    + (full ? '' : `<button type="button" class="ch-sp-act" data-sp-copy="${i}" title="Копія простору" aria-label="Копія простору «${esc(sp.name)}»">⧉</button>`)
                    + (lk ? '' : `<button type="button" class="ch-sp-act" data-sp-edit="${i}" title="Змінити простір" aria-label="Змінити простір «${esc(sp.name)}»">✎</button>`)
                    + (one || lk ? '' : `<button type="button" class="ch-sp-act" data-sp-del="${i}" title="Видалити простір" aria-label="Видалити простір «${esc(sp.name)}»">🗑</button>`) + '</span>' : '')
                + '</span>';
        }).join('')
            + (full ? '' : '<button type="button" class="ch-space ch-add" data-space-add title="Новий робочий простір (копія поточного)" aria-label="Новий робочий простір">+<span class="ch-sheet-only"> Створити</span></button>')
            + '<button type="button" class="ch-help" data-space-help title="Як працює скринер (документація)" aria-label="Довідка про скринер">?</button>';
    }

    let dockAll = false;
    let tfMenu = false;      // випадний список таймфреймів на компʼютері відкритий
    function renderControls() {
        const s = space();
        $('chSort').innerHTML = Object.entries(C.SORTS).map(([k, v]) => `<option value="${k}"${k === s.sort ? ' selected' : ''}>${esc(v.label)}</option>`).join('');
        // на компʼютері таймфрейм простору — випадний список (кнопка «5м ▾», як у Digash)
        const chip = t => `<button type="button" class="ch-chip${t === s.tf ? ' ch-on' : ''}" data-tf="${t}" aria-pressed="${t === s.tf}">${C.tfLabel(t)}</button>`;
        $('chTf').innerHTML = `<button type="button" class="ch-ico ch-tf-btn" data-tf-open aria-haspopup="true" aria-expanded="${tfMenu}" title="Таймфрейм усіх карток простору">${C.tfLabel(s.tf)} ▾</button>`
            + `<span class="ch-tf-menu" role="group" aria-label="Таймфрейми"${tfMenu ? '' : ' hidden'}>${Object.keys(C.TFS).map(chip).join('')}</span>`;
        // на телефоні внизу чотири таймфрейми, решта — кнопкою «⋯» (як «усі таймфрейми» у Digash)
        const dockList = dockAll ? Object.keys(C.TFS) : Object.keys(C.TFS).filter(t => ['1m', '5m', '15m', '1h'].includes(t) || t === s.tf);
        $('chDockTf').innerHTML = dockList.map(chip).join('')
            + `<button type="button" class="ch-chip" data-dock-more aria-expanded="${dockAll}" aria-label="${dockAll ? 'Менше таймфреймів' : 'Усі таймфрейми'}">${dockAll ? '‹' : '⋯'}</button>`;
        $('chSpaceName').textContent = s.name;
        $('chSpaceSub').textContent = marketLabel();
        const press = (id, on) => { const b = $(id); b.setAttribute('aria-pressed', String(!!on)); b.classList.toggle('ch-on', !!on); };
        press('chFavOnly', s.favOnly); press('chAlertsOnly', st.alertsOnly); press('chHeads', st.hideHeads); press('chSync', st.crossSync); press('chFold', st.folded);
        $('chGrid').classList.toggle('ch-heads', !st.hideHeads);
        $('view-charts').classList.toggle('ch-folded', st.folded);
        $('chFold').textContent = st.folded ? '›' : '‹';
        $('chFold').title = st.folded ? 'Показати панель просторів' : 'Сховати панель просторів';
        $('chCols').innerHTML = C.COLS.map(n => `<button type="button" class="ch-chip${n === s.cols ? ' ch-on' : ''}" data-cols="${n}" aria-pressed="${n === s.cols}">${n}</button>`).join('');
        const lim = limitNow();
        $('chLimit').innerHTML = C.LIMITS.map(n => `<option value="${n}"${n === lim ? ' selected' : ''}>${n}</option>`).join('');
        $('chLimit').title = isPhone() ? 'На цьому телефоні (окреме налаштування, простір на комп\'ютері не змінюється)' : '';
        $('chBars').innerHTML = C.BARS.map(n => `<option value="${n}"${n === s.bars ? ' selected' : ''}>${n}</option>`).join('');
        $('chName').value = s.name;
        $('chSearch').value = s.search;
        $('chMinVol').value = s.minVol1h ? s.minVol1h / 1e6 : '';
        $('chMinNatr').value = s.minNatr || '';
        $('chCompact').checked = st.compact;
        $('chDel').disabled = st.spaces.length <= 1 || s.locked;
        // замкнений простір: правила, назву й фільтри не змінюємо (таймфрейм, пошук і обране — можна)
        for (const id of ['chSort', 'chEdit', 'chName', 'chMinVol', 'chMinNatr', 'chBars']) $(id).disabled = !!s.locked;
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
    // Шапка картки в один рядок, як у Digash: знак монети, тикер з .F (ф'ючерс; відкриває повний графік), таймфрейми,
    // помічник, закладка (обране) і «на весь екран». Метрики за 24 год накладені на графік угорі ліворуч.
    const CARD_TFS = ['1m', '5m', '15m', '1h'];
    const fmtCount = tr => (tr === null || tr === undefined ? '—' : tr >= 1e6 ? (tr / 1e6).toFixed(1) + 'M' : tr >= 1e3 ? (tr / 1e3).toFixed(1) + 'K' : String(tr));
    const hue = sym => { let h = 0; for (const ch of sym) h = (h * 31 + ch.charCodeAt(0)) % 360; return h; };
    function cardHtml(r) {
        const tf = cardTf[r.symbol] || space().tf;
        const fav = st.favs.includes(r.symbol);
        const base = r.symbol.replace(/USDT$/, '');
        return `<article class="ch-card" data-sym="${esc(r.symbol)}">
  <header class="ch-head">
    <span class="ch-logo" style="--h:${hue(base)}" aria-hidden="true">${esc(base.replace(/^1000+/, '').slice(0, 1))}</span>
    <button type="button" class="ch-sym" data-copy title="Скопіювати тикер ${esc(r.symbol)}">${esc(base)}<span class="ch-f">.F</span></button>
    <span class="ch-tfs" role="group" aria-label="Таймфрейм картки">${CARD_TFS.map(t => `<button type="button" class="ch-mini${t === tf ? ' ch-on' : ''}" data-ctf="${t}">${C.tfLabel(t)}</button>`).join('')}</span>
    <span class="ch-badge" data-badge hidden></span>
    <span class="ch-acts">
      <button type="button" class="ch-fav${fav ? ' ch-on' : ''}" data-fav aria-pressed="${fav}" title="${fav ? 'Прибрати з обраного' : 'В обране'}" aria-label="Обране">🔖</button>
      <button type="button" class="ch-full" data-coin title="Відкрити на великому графіку (вкладка «Монети»)" aria-label="Великий графік">⤢</button>
    </span>
  </header>
  <div class="ch-body">
    <dl class="ch-stats"${st.compact ? ' hidden' : ''}>
      <div><dt>Об (24г):</dt><dd data-m="vol24"></dd></div>
      <div><dt>Зм (24г):</dt><dd data-m="chg24"></dd></div>
      <div><dt>Вол (24г):</dt><dd data-m="vola24"></dd></div>
      <div><dt>Уг (24г):</dt><dd data-m="trades24"></dd></div>
      <div><dt>Кор (24г):</dt><dd data-m="corr24"></dd></div>
    </dl>
    <canvas class="ch-canvas" aria-label="Графік ${esc(base)}: колесо або щипок — масштаб, перетягування — прокрутка, подвійний клік — до останніх свічок" role="img"></canvas>
    <p class="ch-lite" aria-hidden="true"><b>${esc(base)}</b> <span data-lite-price></span> <span data-lite-chg></span></p>
  </div>
</article>`;
    }

    function fillStats(card, r) {
        const set = (k, text, cls) => { const el = card.querySelector(`[data-m="${k}"]`); if (el) { el.textContent = text; el.className = cls || ''; } };
        set('vol24', usd(r.vol24));
        set('chg24', pct(r.chg24), tone(r.chg24));
        const vo = C.vola24(r);
        set('vola24', vo === null ? '—' : vo.toFixed(2) + '%');
        // угоди й кореляція з BTC — за добу, як у Digash: з 5-хвилинних свічок біржі (288 шт.), лише для карток на екрані.
        // Поки свічки за добу вантажаться (або біржа не дає угод, як Bybit) — «—»; кореляцію до того показуємо з потоку (~8 год).
        if (onScreen(card)) {
            const d = day24(r.symbol);
            if (d) card._d24 = d;
        }
        const d = card._d24 || { trades: null, corr: null };
        set('trades24', fmtCount(d.trades));
        const corr = d.corr !== null ? d.corr : r.corrBtc;
        set('corr24', corr === null || corr === undefined ? '—' : corr.toFixed(2) + '%', tone(corr));
        // легкий вигляд картки поза екраном (поки графік не намальовано): монета, ціна, зміна
        const lp = card.querySelector('[data-lite-price]'), lc = card.querySelector('[data-lite-chg]');
        if (lp) lp.textContent = price(r.price);
        if (lc) { lc.textContent = pct(r.chg24); lc.className = tone(r.chg24); }
    }

    // Угоди й кореляція з BTC за 24 год (C.stats24): свічки 5m за добу з кешу REST (оновлення раз на 5 хв). null — ще вантажиться.
    function day24(sym) {
        const cs = histCandles(sym, '5m', C.DAY_5M);
        if (cs === null) return null;
        const isBtc = sym === 'BTCUSDT';
        const btc = isBtc ? cs : histCandles('BTCUSDT', '5m', C.DAY_5M);
        if (btc === null) return null;
        return C.stats24(cs, btc, window.RowExtras && window.RowExtras.correlation, isBtc);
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
        return v && v.tf === tf ? v : (views[key] = { tf, bars: barsOf(card), end: 0, want: 0, y: null });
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
        return C.TFS[tf] >= 1440 ? `${day}.${String(d.getFullYear()).slice(2)}` : `${day} ${pad2(d.getHours())}:${pad2(d.getMinutes())}${/^\d+s$/.test(tf) ? ':' + pad2(d.getSeconds()) : ''}`;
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
        const w = Math.max(10, cv.clientWidth), fullH = Math.max(10, cv.clientHeight);
        // індикатори — лише на графіку монети (картки з data-draw); кожна панель (RSI, MACD, ATR) забирає смугу знизу
        const ind = card.dataset.draw && window.IndicatorsCore ? indicators.get() : null;
        const nPanes = ind ? window.IndicatorsCore.activePanes(ind).length : 0;
        const paneH = nPanes ? Math.max(48, Math.round(fullH * 0.18)) : 0;
        const h = Math.max(40, fullH - paneH * nPanes);
        if (cv.width !== Math.round(w * dpr) || cv.height !== Math.round(fullH * dpr)) { cv.width = Math.round(w * dpr); cv.height = Math.round(fullH * dpr); }
        const ctx = cv.getContext && cv.getContext('2d');
        if (!ctx) return;
        ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
        ctx.clearRect(0, 0, w, fullH);
        // бліда назва монети й таймфрейм посередині, як водяний знак
        ctx.save();
        ctx.globalAlpha = 0.07; ctx.fillStyle = getComputedStyle(document.documentElement).getPropertyValue('--tx').trim() || '#E6E9F0';
        ctx.font = `700 ${Math.max(16, Math.min(44, Math.round(w / 9)))}px Inter, sans-serif`; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
        ctx.fillText(`${String(sym || '').replace(/USDT$/, '')} ${tf}`, (w - LABEL_W) / 2, h / 2);
        ctx.restore();
        const css = getComputedStyle(document.documentElement);
        const upC = css.getPropertyValue('--up').trim() || '#34D399', dnC = css.getPropertyValue('--dn').trim() || '#FB7185';
        const muC = css.getPropertyValue('--mu').trim() || '#8A93A6', acC = css.getPropertyValue('--ac').trim() || '#22D3EE';
        const plotW = w - LABEL_W;
        const volH = opts.showVol ? Math.round(h * 0.2) : 0;
        const L = C.layout(candles, plotW, h, 6, volH, v0.y);
        cv._layout = { L, plotW, count: candles.length, mainH: h };
        cv._candles = candles;
        if (!L.items.length) {
            ctx.fillStyle = muC; ctx.font = '12px Inter, sans-serif'; ctx.textAlign = 'center';
            ctx.fillText(loading ? `Завантажую свічки ${C.tfLabel(tf)}…` : 'Немає свічок цієї монети на біржі', w / 2, h / 2);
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
        // індикатори на графіку (SMA, EMA, Боллінджер, VWAP) і підписи ввімкнених угорі ліворуч
        const indRes = ind ? indicatorsFor(card, all, tf, ind) : null;
        if (indRes) {
            ctx.save(); ctx.beginPath(); ctx.rect(0, 0, plotW, h); ctx.clip();
            for (const ov of indRes.overlays) for (const ln of ov.lines) {
                ctx.strokeStyle = IND_C[ln.key] || muC; ctx.lineWidth = MID_LINES.includes(ln.key) ? 1 : 1.3; ctx.globalAlpha = ov.id === 'bb' ? 0.8 : 1;
                ctx.setLineDash(MID_LINES.includes(ln.key) ? [3, 3] : []);
                if (ln.dots) { ctx.fillStyle = IND_C[ln.key] || muC; L.items.forEach((it, i) => { const p = ln.values[first + i]; if (p !== null && p !== undefined) ctx.fillRect(it.cx - 1, yOf(p) - 1, 2.5, 2.5); }); continue; }
                strokeSeries(ctx, ln.values, first, L.items, yOf);
            }
            ctx.restore(); ctx.setLineDash([]); ctx.globalAlpha = 1; ctx.lineWidth = 1;
            ctx.font = '9px Inter, sans-serif'; ctx.textAlign = 'left';
            let lx = 4;
            for (const ov of indRes.overlays) { ctx.fillStyle = IND_C[ov.lines[0].key] || muC; ctx.fillText(ov.label, lx, 11); lx += ctx.measureText(ov.label).width + 8; }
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
        // свої малюнки (лише графіки з data-draw: «Монети») і точка трендової лінії, що малюється зараз
        if (card.dataset.draw) paintDrawings(ctx, card, sym, candles, L, plotW, yOf);
        if (card.dataset.draw && window.myTrades) window.myTrades.paint(ctx, sym, { candles, step: L.step, plotW, min: L.min, max: L.max, yOf, up: upC, down: dnC, muted: muC, price });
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
        if (v0.y) { ctx.fillStyle = muC; ctx.textAlign = 'right'; ctx.fillText('A', w - 4, 12); }      // шкала ціни вручну
        // панелі індикаторів під графіком: RSI 0–100 з рівнями 30/70, MACD з гістограмою, ATR
        if (indRes) indRes.panes.forEach((pn, k) => paintPane(ctx, pn, { top: h + k * paneH, height: paneH, plotW, w, first, items: L.items, count: candles.length, muC, upC, dnC, lnC: css.getPropertyValue('--ln').trim() || '#222838' }));
        // спільний хрестик: час свічки під курсором на іншій картці сітки
        if (st.crossSync && syncT && syncT.src !== card && card.closest('#chGrid')) {
            const sx = C.xAtTime(candles, syncT.t, L.step);
            if (sx !== null && sx >= 0 && sx <= plotW) {
                ctx.strokeStyle = muC; ctx.setLineDash([2, 3]);
                ctx.beginPath(); ctx.moveTo(Math.round(sx) + 0.5, 0); ctx.lineTo(Math.round(sx) + 0.5, fullH); ctx.stroke(); ctx.setLineDash([]);
            }
        }
        // хрестик під курсором: лінії, ціна праворуч, час свічки внизу
        const hv = hover[vkOf(card)];
        if (hv && hv.x >= 0 && hv.x <= plotW && hv.y >= 0 && hv.y <= fullH) {
            const i = C.indexAtX(L, hv.x), it = L.items[i], c = candles[i];
            ctx.strokeStyle = muC; ctx.setLineDash([2, 3]);
            ctx.beginPath(); ctx.moveTo(Math.round(it.cx) + 0.5, 0); ctx.lineTo(Math.round(it.cx) + 0.5, fullH);
            ctx.moveTo(0, Math.round(hv.y) + 0.5); ctx.lineTo(plotW, Math.round(hv.y) + 0.5); ctx.stroke(); ctx.setLineDash([]);
            const p = hv.y <= h ? C.priceAtY(L, hv.y) : null;
            const boxY = Math.max(2, Math.min(h - 16, hv.y - 7));
            if (p !== null) { ctx.fillStyle = acC; ctx.fillRect(plotW + 1, boxY, LABEL_W - 2, 14); }
            ctx.fillStyle = css.getPropertyValue('--actx').trim() || '#0B0F17'; ctx.textAlign = 'left';
            if (p !== null) ctx.fillText(price(p), plotW + 4, boxY + 10);
            if (c && Number.isFinite(c.time)) {
                const t = timeLabel(c.time, tf);
                const tw = ctx.measureText(t).width + 8;
                const tx = Math.max(0, Math.min(plotW - tw, it.cx - tw / 2));
                ctx.fillStyle = acC; ctx.fillRect(tx, fullH - 15, tw, 14);
                ctx.fillStyle = css.getPropertyValue('--actx').trim() || '#0B0F17'; ctx.fillText(t, tx + 4, fullH - 5);
            }
        }
    }

    // ---------- індикатори графіка монети (indicators-core.js): одні налаштування для всіх монет, у цьому браузері ----------
    const IND_KEY = 'okavo_scope_indicators_v1';
    const IND_C = { own1: '#F97316', own2: '#14B8A6', sma: '#F59E0B', ema: '#8B5CF6', bbU: '#06B6D4', bbM: '#06B6D4', bbL: '#06B6D4', vwap: '#EC4899',
        wma: '#84CC16', keltU: '#A3A3F5', keltM: '#A3A3F5', keltL: '#A3A3F5', donchU: '#FB923C', donchM: '#FB923C', donchL: '#FB923C',
        stU: '#34D399', stD: '#FB7185', sar: '#FBBF24', ichiT: '#22D3EE', ichiK: '#F472B6', ichiA: '#34D399', ichiB: '#FB7185',
        rsi: '#8B5CF6', macd: '#06B6D4', macdS: '#F59E0B', atr: '#EC4899', stochK: '#06B6D4', stochD: '#F59E0B', cci: '#84CC16',
        adx: '#FBBF24', adxP: '#34D399', adxM: '#FB7185', mfi: '#EC4899', obv: '#22D3EE' };
    const MID_LINES = ['bbM', 'keltM', 'donchM'];          // середини каналів — тонким пунктиром
    const indicators = (() => {
        const I = () => window.IndicatorsCore;
        let cur = null;
        const get = () => {
            if (!cur) { let raw = null; try { raw = JSON.parse(localStorage.getItem(IND_KEY) || 'null'); } catch (e) { /* пошкоджено */ } cur = I().normalize(raw); }
            return cur;
        };
        const set = next => { cur = I().normalize(next); try { localStorage.setItem(IND_KEY, JSON.stringify(cur)); } catch (e) { /* приватний режим */ } indCache.clear(); return cur; };
        return { get, set };
    })();
    const indCache = new Map();   // ключ виду → { key, res }; перераховується лише з новою свічкою чи новими налаштуваннями
    function indicatorsFor(card, all, tf, s) {
        if (!all.length) return null;
        const key = `${tf}|${all.length}|${all[all.length - 1].time}|${all[all.length - 1].close}|${JSON.stringify(s)}`;
        const c = indCache.get(vkOf(card));
        if (c && c.key === key) return c.res;
        const res = window.IndicatorsCore.compute(all, s);
        indCache.set(vkOf(card), { key, res });
        return res;
    }
    // Лінія ряду values (уся історія) у видимій частині: індекс first — перша видима свічка
    function strokeSeries(ctx, values, first, items, yOf) {
        ctx.beginPath();
        let on = false;
        for (let i = 0; i < items.length; i++) {
            const v = values[first + i];
            if (v === null || v === undefined) { on = false; continue; }
            const x = items[i].cx, y = yOf(v);
            if (on) ctx.lineTo(x, y); else { ctx.moveTo(x, y); on = true; }
        }
        ctx.stroke();
    }
    const compact = v => (Math.abs(v) >= 1e9 ? (v / 1e9).toFixed(2) + 'B' : Math.abs(v) >= 1e6 ? (v / 1e6).toFixed(1) + 'M' : (v / 1e3).toFixed(1) + 'K');
    function paintPane(ctx, pn, o) {
        const rg = window.IndicatorsCore.paneRange(pn, o.first, o.first + o.count);
        ctx.strokeStyle = o.lnC; ctx.lineWidth = 1;
        ctx.beginPath(); ctx.moveTo(0, o.top + 0.5); ctx.lineTo(o.w, o.top + 0.5); ctx.stroke();
        ctx.font = '9px Inter, sans-serif'; ctx.textAlign = 'left'; ctx.fillStyle = o.muC;
        ctx.fillText(pn.label, 4, o.top + 11);
        if (!rg) return;
        const top = o.top + 4, hh = o.height - 8;
        const yOf = v => top + (rg.max - v) / (rg.max - rg.min) * hh;
        ctx.save(); ctx.beginPath(); ctx.rect(0, o.top, o.plotW, o.height); ctx.clip();
        ctx.setLineDash([2, 3]); ctx.strokeStyle = o.muC; ctx.globalAlpha = 0.6;
        for (const g of pn.guides || []) { const y = Math.round(yOf(g)) + 0.5; ctx.beginPath(); ctx.moveTo(0, y); ctx.lineTo(o.plotW, y); ctx.stroke(); }
        ctx.setLineDash([]); ctx.globalAlpha = 1;
        if (pn.hist) {
            const y0 = yOf(0);
            for (let i = 0; i < o.items.length; i++) {
                const v = pn.hist[o.first + i];
                if (v === null || v === undefined) continue;
                const it = o.items[i], y = yOf(v);
                ctx.fillStyle = v >= 0 ? o.upC : o.dnC; ctx.globalAlpha = 0.5;
                ctx.fillRect(it.x, Math.min(y, y0), Math.max(1, it.w), Math.max(1, Math.abs(y0 - y)));
            }
            ctx.globalAlpha = 1;
        }
        for (const ln of pn.lines) { if (ln.hidden) continue; ctx.strokeStyle = IND_C[ln.key] || o.muC; ctx.lineWidth = 1.2; strokeSeries(ctx, ln.values, o.first, o.items, yOf); }
        ctx.restore(); ctx.lineWidth = 1;
        // остання видима величина праворуч
        const lastLine = pn.lines[0].values;
        let last = null;
        for (let i = o.first + o.count - 1; i >= o.first; i--) if (lastLine[i] !== null && lastLine[i] !== undefined) { last = lastLine[i]; break; }
        ctx.font = '9px "JetBrains Mono", monospace'; ctx.fillStyle = IND_C[pn.lines[0].key] || o.muC;
        if (last !== null) ctx.fillText(Math.abs(last) >= 1e4 ? compact(last) : Math.abs(last) >= 100 ? last.toFixed(1) : Math.abs(last) >= 1 ? last.toFixed(2) : last.toPrecision(3), o.plotW + 4, Math.min(o.top + o.height - 4, Math.max(o.top + 12, yOf(last) + 3)));
    }

    // ---------- малюнки на графіку монети (горизонтальні й трендові лінії), по монеті в цьому браузері ----------
    const DRAW_KEY = 'okavo_scope_drawings_v1';
    const drawings = (() => {
        let all = {};
        try { const o = JSON.parse(localStorage.getItem(DRAW_KEY) || 'null'); if (o && typeof o === 'object') all = o; } catch (e) { /* пошкоджено — з нуля */ }
        const save = () => { try { localStorage.setItem(DRAW_KEY, JSON.stringify(all)); } catch (e) { /* приватний режим */ } };
        const get = sym => C.normalizeDrawings(all[sym]);
        return {
            get,
            add: (sym, d) => { all[sym] = C.normalizeDrawings([...get(sym), d]); save(); },
            undo: sym => { const l = get(sym); l.pop(); all[sym] = l; if (!l.length) delete all[sym]; save(); },
            clear: sym => { delete all[sym]; save(); }
        };
    })();
    function paintDrawings(ctx, card, sym, candles, L, plotW, yOf) {
        const css = getComputedStyle(document.documentElement);
        const hC = css.getPropertyValue('--warn').trim() || '#FBBF24', tC = css.getPropertyValue('--ac2').trim() || '#8B5CF6';
        ctx.save();
        ctx.beginPath(); ctx.rect(0, 0, plotW, ctx.canvas.height); ctx.clip();
        ctx.lineWidth = 1.5; ctx.font = '10px "JetBrains Mono", monospace';
        for (const d of drawings.get(sym)) {
            if (d.type === 'h') {
                const y = Math.round(yOf(d.price)) + 0.5;
                ctx.strokeStyle = hC; ctx.beginPath(); ctx.moveTo(0, y); ctx.lineTo(plotW, y); ctx.stroke();
                ctx.fillStyle = hC; ctx.textAlign = 'left'; ctx.fillText(price(d.price), 4, y - 3);
            } else {
                const x1 = C.xAtTime(candles, d.t1, L.step), x2 = C.xAtTime(candles, d.t2, L.step);
                if (x1 === null || x2 === null) continue;
                // промінь: від першої точки через другу до правого краю
                const slope = (yOf(d.p2) - yOf(d.p1)) / (x2 - x1);
                const xr = Math.max(x1, x2) < plotW ? plotW : Math.max(x1, x2);
                ctx.strokeStyle = tC; ctx.beginPath(); ctx.moveTo(x1, yOf(d.p1)); ctx.lineTo(xr, yOf(d.p1) + slope * (xr - x1)); ctx.stroke();
            }
        }
        const pend = card._pending;
        if (pend && pend.sym === sym) {
            const x = C.xAtTime(candles, pend.t, L.step);
            if (x !== null) { ctx.fillStyle = tC; ctx.beginPath(); ctx.arc(x, yOf(pend.p), 4, 0, Math.PI * 2); ctx.fill(); }
        }
        ctx.restore();
    }
    // Натискання на графік з вибраним інструментом: лінія, трендова (дві точки) або алерт на ціну
    function useTool(card, pos) {
        const cv = card.querySelector('canvas'), lay = cv._layout, sym = card.dataset.sym, tool = card.dataset.tool;
        if (!lay || !lay.L || !lay.L.items.length || pos.x > lay.plotW || pos.y > (lay.mainH || Infinity)) return;
        const p = C.priceAtY(lay.L, pos.y);
        if (!(p > 0)) return;
        const done = () => { delete card._pending; card.dispatchEvent(new CustomEvent('scope:tool-done', { bubbles: true })); draw(card); };
        if (tool === 'hline') { drawings.add(sym, { type: 'h', price: p }); done(); return; }
        if (tool === 'alert') { done(); if (window.prefillServerAlert) window.prefillServerAlert({ symbol: sym, price: p }); return; }
        if (tool === 'trend') {
            const t = C.timeAtX(cv._candles, pos.x, lay.L.step);
            if (t === null) return;
            const pend = card._pending;
            if (!pend || pend.sym !== sym) { card._pending = { sym, t, p }; draw(card); return; }
            if (t !== pend.t) drawings.add(sym, { type: 't', t1: pend.t, p1: pend.p, t2: t, p2: p });
            done();
        }
    }
    // Поточна шкала ціни картки: ручна або та, що зараз намальована автомасштабом
    function rangeOf(card) {
        const v = viewOf(card), lay = card.querySelector('canvas')._layout;
        if (v.y) return v.y;
        return lay && lay.L && lay.L.min !== null ? { min: lay.L.min, max: lay.L.max } : null;
    }
    const onAxis = (card, pos) => { const lay = card.querySelector('canvas')._layout; return !!lay && pos.x > lay.plotW; };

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
            const pos = plotPos(e.target, e), { x } = pos;
            if (onAxis(card, pos)) {                                                   // колесо над шкалою ціни — масштаб по вертикалі
                const r = rangeOf(card); if (!r) return;
                viewOf(card).y = C.scaleRange(r, Math.exp(Math.max(-1, Math.min(1, e.deltaY * 0.002))));
                draw(card); return;
            }
            if (Math.abs(e.deltaX) > Math.abs(e.deltaY)) panBy(card, -e.deltaX);     // горизонтальна прокрутка тачпада
            else zoomAt(card, Math.exp(Math.max(-1, Math.min(1, e.deltaY * 0.002))), x);
        }, { passive: false });
        grid.addEventListener('pointerdown', e => {
            const card = cardOf(e.target); if (!card || (e.pointerType === 'mouse' && e.button !== 0)) return;
            const pos0 = plotPos(e.target, e);
            if (card.dataset.tool && !pts.size) { useTool(card, pos0); return; }      // інструмент малювання: натискання ставить точку
            try { e.target.setPointerCapture(e.pointerId); } catch (err) { /* старі браузери — без захоплення */ }
            pts.set(e.pointerId, pos0);
            if (pts.size === 2) {
                const [a, b] = [...pts.values()];
                drag = { card, pinch: { dist: Math.hypot(a.x - b.x, a.y - b.y) || 1 } };
            } else if (onAxis(card, pos0)) drag = { card, axis: { y0: e.clientY, r0: rangeOf(card) } };   // тягнути шкалу ціни
            else drag = { card, lastX: e.clientX, lastY: e.clientY };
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
            if (drag && drag.card === card && pts.has(e.pointerId) && drag.axis) {
                if (drag.axis.r0) { viewOf(card).y = C.scaleRange(drag.axis.r0, Math.exp((e.clientY - drag.axis.y0) * 0.01)); draw(card); }
                return;
            }
            if (drag && drag.card === card && pts.has(e.pointerId) && drag.lastX !== undefined) {
                const dx = e.clientX - drag.lastX, dy = e.clientY - (drag.lastY === undefined ? e.clientY : drag.lastY);
                drag.lastX = e.clientX; drag.lastY = e.clientY;
                const v = viewOf(card), lay = card.querySelector('canvas')._layout;
                if (dy && v.y && lay && lay.L) v.y = C.panRange(v.y, dy, lay.L.innerH);   // ручна шкала: тягнути й по вертикалі
                if (dx) { delete hover[vkOf(card)]; panBy(card, dx); }
                else if (dy && v.y) draw(card);
                return;
            }
            if (e.pointerType === 'mouse') { hover[vkOf(card)] = pos; draw(card); syncHover(card, pos); }
        });
        const up = e => {
            pts.delete(e.pointerId);
            if (!drag) return;
            const card = drag.card;
            if (pts.size === 1) { drag = { card, lastX: undefined, lastY: undefined }; return; }     // з двох пальців лишився один — без стрибка
            if (!pts.size) { card.classList.remove('ch-grab'); if (e.pointerType !== 'mouse') delete hover[vkOf(card)]; drag = null; draw(card); }
        };
        grid.addEventListener('pointerup', up);
        grid.addEventListener('pointercancel', up);
        grid.addEventListener('pointerout', e => {
            const card = cardOf(e.target); if (!card || pts.size || e.pointerType !== 'mouse') return;
            delete hover[vkOf(card)]; draw(card); syncHover(card, null);
        });
        grid.addEventListener('dblclick', e => {
            const card = cardOf(e.target); if (!card) return;
            const v = viewOf(card);
            if (onAxis(card, plotPos(e.target, e))) { v.y = null; draw(card); return; }    // подвійний клік по шкалі — автомасштаб ціни
            v.bars = barsOf(card); v.end = 0; v.want = 0; v.y = null;
            draw(card);
        });
    }

    // Монети з серверних алертів (server-alerts.js): Set, 'all' або null (не ввійшли); кеш на хвилину
    const alertSyms = { value: undefined, at: 0, pending: false };
    function refreshAlertSyms(force) {
        if (alertSyms.pending || (!force && Date.now() - alertSyms.at < 60e3 && alertSyms.value !== undefined)) return;
        if (typeof window.alertSymbols !== 'function') { alertSyms.value = null; alertSyms.at = Date.now(); return; }
        alertSyms.pending = true;
        window.alertSymbols().then(v => { alertSyms.value = v; }, () => { alertSyms.value = null; })
            .then(() => { alertSyms.pending = false; alertSyms.at = Date.now(); shown = []; render(); });
    }
    // Аркуш просторів на телефоні (на компʼютері панель просто стоїть над сіткою)
    function openPanel() { $('view-charts').classList.add('ch-sheet-open'); $('chBg').hidden = false; $('chSpaceBtn').setAttribute('aria-expanded', 'true'); }
    function closePanel() { $('view-charts').classList.remove('ch-sheet-open'); $('chBg').hidden = true; $('chSpaceBtn').setAttribute('aria-expanded', 'false'); }

    function render() {
        if (!visible()) return;
        const grid = $('chGrid');
        const s = space();
        grid.style.setProperty('--ch-cols', s.cols);
        const allowed = window.scopeBlacklist ? rows.filter(r => !window.scopeBlacklist.has(r.symbol)) : rows;
        // порядок: свіжий або «заморожений» до наступного пересортування (налаштування простору)
        const now = Date.now(), oc = orderCache[st.active];
        const due = s.resort === 0 || !oc || (s.resort > 0 && now - oc.at >= s.resort * 1000);
        const ranked = C.keepOrder(C.rankRows(allowed, s, st.favs), due ? null : oc.syms);
        if (due) orderCache[st.active] = { at: now, syms: ranked.map(r => r.symbol) };
        // 🔔 — лише монети з ваших серверних алертів (список монет правил; правило «усі монети» нічого не відсікає)
        let pool = ranked, note = '';
        if (st.alertsOnly) {
            const al = alertSyms.value;
            if (al === undefined) { note = 'Читаю ваші алерти…'; refreshAlertSyms(); }
            else if (al === null) note = 'Монети з алертів видно після входу в акаунт Scope (меню профілю). Поки показую всі.';
            else if (al !== 'all') { pool = ranked.filter(r => al.has(r.symbol)); if (!pool.length) note = 'У ваших алертах ще немає монет із цього списку. Алерт можна створити у «Алерти» або з графіка монети.'; }
        }
        $('chFilterNote').hidden = !note;
        $('chFilterNote').textContent = note;
        const picked = pool.slice(0, limitNow());
        const syms = picked.map(r => r.symbol);
        $('chCount').textContent = rows.length ? `${picked.length} з ${rows.length} монет${feedSource() === 'bybit' ? ' · Bybit' : ''}${isPhone() ? ' · телефон' : ''}` : '';
        if (!rows.length) {
            // довго без даних — кажемо прямо, що біржі не відповідають (а не «чекаю» без кінця)
            grid.innerHTML = Date.now() - startedAt > NO_DATA_MS
                ? '<p class="lv-empty">Біржі не відповідають цьому браузеру: ні Binance Futures, ні Bybit не віддали дані. Перевірте інтернет або VPN і натисніть ↻. Сітка з\'явиться сама, щойно дані прийдуть.</p>'
                : '<p class="lv-empty">Чекаю дані з біржі… Сітка з\'явиться, щойно прийдуть перші свічки (Binance Futures, а якщо він не відповідає — Bybit).</p>';
            shown = [];
            return;
        }
        if (!picked.length) {
            grid.innerHTML = st.alertsOnly && pool !== ranked ? '' : `<p class="lv-empty">${s.favOnly ? 'В обраному немає монет із потоку. Додайте зірочкою на картці.' : 'Жодна монета не проходить фільтри цього простору.'}</p>`;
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

    // Натиск на тикер копіює його (як у Digash): BTCUSDT → буфер обміну, коротко «✓ скопійовано»
    function copyTicker(btn, sym) {
        const done = ok => {
            btn.classList.toggle('ch-copied', ok);
            btn.dataset.copied = ok ? '1' : '0';
            btn.title = ok ? `Скопійовано: ${sym}` : `Не вдалося скопіювати ${sym}`;
            clearTimeout(btn._t); btn._t = setTimeout(() => { btn.classList.remove('ch-copied'); btn.title = `Скопіювати тикер ${sym}`; }, 1500);
        };
        // браузер може не відповісти на запит до буфера обміну (без дозволу) — тоді за 2 с кажемо, що не вдалося
        let settled = false;
        const finish = ok => { if (!settled) { settled = true; done(ok); } };
        setTimeout(() => finish(false), 2000);
        try {
            if (navigator.clipboard && navigator.clipboard.writeText) { navigator.clipboard.writeText(sym).then(() => finish(true), () => finish(false)); return; }
        } catch (e) { /* без буфера обміну */ }
        finish(false);
    }

    function rebuild() { shown = []; renderSpaces(); renderControls(); render(); }

    function bind() {
        $('chSpaces').addEventListener('click', e => {
            const b = e.target.closest('button');
            if (!b) return;
            if (b.dataset.spLock !== undefined) { setSpace({ locked: !space().locked }); rebuild(); return; }
            if (b.hasAttribute('data-space-help')) { closePanel(); window.openTab('docs', $('nav-docs')); return; }
            if (b.dataset.spEdit !== undefined) {
                if (space().locked) return;
                closePanel();
                if (window.openSpaceWizard) window.openSpaceWizard(space(), { title: `Простір «${space().name}»` }).then(next => applySpace(next, false));
                return;
            }
            if (b.dataset.spCopy !== undefined) {
                st = C.addSpace(st, (space().name + ' (копія)').slice(0, 24));
                save(); rebuild(); return;
            }
            if (b.dataset.spDel !== undefined) {
                if (st.spaces.length <= 1 || space().locked || !confirm(`Видалити робочий простір «${space().name}»?`)) return;
                st = C.removeSpace(st, st.active);
                for (const k of Object.keys(orderCache)) delete orderCache[k];
                save(); rebuild(); return;
            }
            if (b.hasAttribute('data-space-add')) {
                closePanel();
                // новий простір — через майстер, з налаштувань поточного як основи
                if (window.openSpaceWizard) {
                    window.openSpaceWizard({ ...space(), name: '' }, { title: 'Новий робочий простір' }).then(next => applySpace(next, true));
                    return;
                }
                st = C.addSpace(st, '');
            } else { st.active = +b.dataset.space; if (isPhone()) closePanel(); }
            save(); rebuild();
        });
        $('chSpaceBtn').addEventListener('click', () => ($('view-charts').classList.contains('ch-sheet-open') ? closePanel() : openPanel()));
        $('chPanelClose').addEventListener('click', closePanel);
        $('chBg').addEventListener('click', closePanel);
        document.addEventListener('keydown', e => { if (e.key === 'Escape' && $('view-charts').classList.contains('ch-sheet-open')) closePanel(); });
        $('chFavOnly').addEventListener('click', () => { setSpace({ favOnly: !space().favOnly }); renderControls(); shown = []; render(); });
        $('chAlertsOnly').addEventListener('click', () => { st.alertsOnly = !st.alertsOnly; save(); if (st.alertsOnly) refreshAlertSyms(true); renderControls(); shown = []; render(); });
        $('chHeads').addEventListener('click', () => { st.hideHeads = !st.hideHeads; save(); renderControls(); $('chGrid').querySelectorAll('.ch-card').forEach(drawIfSeen); });
        $('chSync').addEventListener('click', () => { st.crossSync = !st.crossSync; syncT = null; save(); renderControls(); $('chGrid').querySelectorAll('.ch-card').forEach(drawIfSeen); });
        $('chFold').addEventListener('click', () => { st.folded = !st.folded; save(); renderControls(); });
        $('chDel').addEventListener('click', () => {
            if (st.spaces.length <= 1 || space().locked) return;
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
            if (space().locked) return;
            closePanel();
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
        const onTf = e => {
            const b = e.target.closest('[data-tf]'); if (!b) return;
            tfMenu = false;
            setSpace({ tf: b.dataset.tf });
            for (const k of Object.keys(cardTf)) delete cardTf[k];
            for (const k of Object.keys(views)) delete views[k];
            shown = []; renderControls(); render();
        };
        $('chTf').addEventListener('click', e => {
            // stopPropagation: кнопку перемальовано, і закриття «клік поза списком» не має її сплутати з кліком поза ним
            if (e.target.closest('[data-tf-open]')) { e.stopPropagation(); tfMenu = !tfMenu; renderControls(); return; }
            onTf(e);
        });
        document.addEventListener('click', e => { if (tfMenu && !e.target.closest('#chTf')) { tfMenu = false; renderControls(); } });
        $('chDockTf').addEventListener('click', e => {
            if (e.target.closest('[data-dock-more]')) { dockAll = !dockAll; renderControls(); return; }
            dockAll = false; onTf(e);
        });
        $('chCols').addEventListener('click', e => {
            const b = e.target.closest('[data-cols]'); if (!b) return;
            setSpace({ cols: +b.dataset.cols }); renderControls(); render();
        });
        $('chSearch').addEventListener('input', e => { setSpace({ search: e.target.value }); render(); });
        $('chMinVol').addEventListener('input', e => { setSpace({ minVol1h: Math.max(0, parseFloat(e.target.value) || 0) * 1e6 }); render(); });
        $('chMinNatr').addEventListener('input', e => { setSpace({ minNatr: Math.max(0, parseFloat(e.target.value) || 0) }); render(); });
        $('chCompact').addEventListener('change', e => { st.compact = e.target.checked; save(); shown = []; render(); });

        $('chGrid').addEventListener('click', e => {
            const card = e.target.closest('.ch-card'); if (!card) return;
            const sym = card.dataset.sym;
            if (e.target.closest('[data-fav]')) { st = C.toggleFav(st, sym); save(); shown = []; render(); return; }
            const t = e.target.closest('[data-ctf]');
            if (t) { cardTf[sym] = t.dataset.ctf; card.querySelectorAll('[data-ctf]').forEach(x => x.classList.toggle('ch-on', x === t)); draw(card); return; }
            if (e.target.closest('[data-coin]') && window.openCoin) { window.openCoin(sym); return; }
            const cp = e.target.closest('[data-copy]');
            if (cp) copyTicker(cp, sym);
        });

        bindChartGestures($('chGrid'));
        window.addEventListener('scope:rows', e => { rows = Array.isArray(e.detail) ? e.detail : []; for (const r of rows) rowBy.set(r.symbol, r); render(); });
        window.addEventListener('scope:blacklist', render);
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
        window.ScopeCharts = {
            draw, bindGestures: bindChartGestures, row: sym => rowBy.get(sym), provide: (name, fn) => providers.set(name, fn),
            drawings: { get: drawings.get, undo: drawings.undo, clear: drawings.clear },
            autoScale: card => { viewOf(card).y = null; draw(card); },
            indicators: { get: () => indicators.get(), set: next => indicators.set(next) }
        };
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
