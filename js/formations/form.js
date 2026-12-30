// Вкладка «Формації»: запускає детектор (formations.js) на живих свічках у трьох стилях (1m, 5m, 15m), веде історію
// сигналів у браузері й показує статистику відпрацювання за 24 год, 7 і 30 днів та весь час. «Сервер 24/7» — ті самі формації,
// які цілодобово рахує функція market (market-server.js); локальна історія від цього не змінюється.
(function () {
    'use strict';

    const STORE_KEY = 'cs_form_v1';
    const SCAN_MS = 5000;
    const DAY = 24 * 60 * 60000;
    const TYPE_NAMES = window.Formations.NAMES;
    const isExp = type => window.Formations.EXPERIMENTAL.includes(type);
    const EXP_TAG = ' <span class="lv-mu" title="На історії вересня–грудня 2026 після комісій переважно в мінусі">· експериментальна</span>';
    const STYLES = window.Formations.STYLES;
    const state = { signals: [], type: 'all', style: 'all', styles: Object.keys(STYLES), onlyOpen: false, sound: false, src: 'local', server: null, serverErr: '' };

    const esc = s => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
    const visible = id => { const el = document.getElementById(id); return !!el && !el.classList.contains('hidden'); };
    const STATUSES = ['open', 'win', 'loss', 'expired', 'unknown'];
    const validSignal = s => s && typeof s.id === 'string' && TYPE_NAMES[s.type] && (s.side === 'long' || s.side === 'short')
        && ['time', 'entry', 'stop', 'take'].every(k => Number.isFinite(s[k])) && STATUSES.includes(s.status)
        && (s.style === undefined || STYLES[s.style]);
    const styleOf = s => s.style || 'scalp';

    function load() {
        try {
            const saved = JSON.parse(localStorage.getItem(STORE_KEY) || 'null');
            if (saved && Array.isArray(saved.signals)) state.signals = saved.signals.filter(validSignal);   // пошкоджені записи відкидаємо
            if (saved && typeof saved.sound === 'boolean') state.sound = saved.sound;
            if (saved && typeof saved.onlyOpen === 'boolean') state.onlyOpen = saved.onlyOpen;
            if (saved && (saved.type === 'all' || TYPE_NAMES[saved.type])) state.type = saved.type;
            if (saved && saved.src === 'server') state.src = 'server';
            if (saved && (saved.style === 'all' || STYLES[saved.style])) state.style = saved.style;
            if (saved && Array.isArray(saved.styles)) state.styles = saved.styles.filter(x => STYLES[x]);
        } catch (e) { /* сховище недоступне або пошкоджене — починаємо з порожньої історії */ }
    }
    function save() {
        try { localStorage.setItem(STORE_KEY, JSON.stringify({ signals: state.signals, sound: state.sound, onlyOpen: state.onlyOpen, type: state.type, style: state.style, styles: state.styles, src: state.src })); }
        catch (e) { /* приватний режим або переповнення: історія не збережеться, це не критично */ }
    }

    // Один прохід: нові формації по всіх монетах, потім результат для відкритих сигналів
    function scan() {
        const feed = window.liveFeed;
        if (!feed) return;
        const now = Date.now();
        const candlesBy = new Map();
        const fresh = [];
        for (const row of feed.getRows()) {
            const cs = feed.getCandles(row.symbol);
            if (!window.Formations.isFresh(cs, now)) continue;        // сон пристрою або обрив: старі свічки не аналізуємо
            const walls = window.Formations.freshWalls(window.densFeed ? window.densFeed.forSymbol(row.symbol) : [], now);
            for (const style of Object.keys(STYLES)) {
                const tf = STYLES[style].tf;
                const c = tf === 1 ? cs : window.Metrics.aggregate(cs, tf);
                candlesBy.set(row.symbol + '|' + style, c);
                if (state.styles.includes(style)) fresh.push(...window.Formations.detect(row.symbol, c, { walls, style }));
            }
        }
        const before = state.signals;
        let next = window.Formations.addSignals({ signals: before }, fresh).signals;
        const added = next.filter(s => !before.some(b => b.id === s.id));
        next = next.map(s => {
            if (s.status !== 'open') return s;
            const cs = candlesBy.get(s.symbol + '|' + styleOf(s));
            if (!cs) return s;                                         // немає свіжих даних — не вирішуємо за відсутності фактів
            const res = window.Formations.evaluate(s, cs.slice(0, -1), now);
            return res.status === s.status ? s : { ...s, ...res };
        });
        const changed = added.length > 0 || next.some((s, i) => s !== before[i] && !added.includes(s));
        if (!changed) return;
        state.signals = next;
        save();
        if (added.length && state.sound && window.beep) window.beep(added.some(s => s.side === 'long') ? 740 : 520);
        if (added.length && state.sound && window.scopeVoice) window.scopeVoice.say(window.VoiceCore.formationPhrases(added, window.ChartsCore.FORMATIONS));
        render();
    }

    const fmtTime = t => {
        const d = new Date(t), today = new Date();
        const hm = d.toLocaleTimeString('uk-UA', { hour: '2-digit', minute: '2-digit' });
        return d.toDateString() === today.toDateString() ? hm : d.toLocaleDateString('uk-UA', { day: '2-digit', month: '2-digit' }) + ' ' + hm;
    };
    const rText = r => (r > 0 ? '+' : '') + r.toFixed(1) + 'R';
    function statusCell(s) {
        if (s.status === 'open') return '<span class="lv-mu">⏳ відкрита</span>';
        if (s.status === 'win') return `<span class="lv-up">✅ ${rText(s.r)}</span>`;
        if (s.status === 'loss') return `<span class="lv-dn">❌ ${rText(s.r)}</span>`;
        if (s.status === 'expired') return `<span class="${s.r >= 0 ? 'lv-up' : 'lv-dn'}">⏱ ${rText(s.r)}</span>`;
        return '<span class="lv-mu">? невідомо</span>';
    }
    function statCell(t) {
        if (!t) return '<td class="lv-mu">—</td>';
        const wr = t.winrate === null ? '—' : t.winrate.toFixed(0) + '%';
        const r = t.avgR === null ? '' : ` · ${rText(t.avgR)}`;
        const net = t.avgNetR === null ? '' : `<span class="${t.avgNetR >= 0 ? 'lv-up' : 'lv-dn'}"> (нетто ${rText(t.avgNetR)})</span>`;
        const open = t.open ? `<span class="lv-mu"> (${t.open} відкр.)</span>` : '';
        return `<td>${t.n}${open}<span class="lv-mu"> · </span>${wr}${r}${net}</td>`;
    }

    // ---- серверний збирач ----
    const onServer = () => state.src === 'server';
    const serverSignals = () => window.MarketCore.signals(state.server && state.server.list, TYPE_NAMES);
    const serverStale = now => !!(state.server && state.server.stats) && now - state.server.stats.at > 3 * window.MarketCore.STALE_MS;    // статистика — раз на 5 хв
    function serverNote(now) {
        if (state.serverErr) return `Сервер: ${state.serverErr}. Спробуємо знову за хвилину.`;
        if (!state.server) return 'Завантаження…';
        const s = state.server.stats;
        if (!s || !s.since) return 'Сервер щойно почав збирати формації: статистика з’явиться за кілька хвилин.';
        const old = serverStale(now) ? ` Дані застаріли: останнє оновлення ${window.MarketCore.ageText(now - s.at)} тому.` : '';
        return `Сервер збирає формації з ${fmtTime(s.since)}, 40 монет Bybit, зберігає 31 день. Поки історії менше, ніж 7 чи 30 днів, ці стовпці показують те, що вже є.${old}`;
    }
    let loadServer = () => {};
    async function fetchServer() {
        try {
            const [st, list] = await Promise.all([window.marketServer.fact('fstats'), window.marketServer.signals(state)]);
            return () => { state.server = { stats: st && st.data, list }; state.serverErr = ''; render(); };
        } catch (e) { return () => { state.serverErr = e.message; render(); }; }
    }
    const filtersChanged = () => { save(); render(); if (onServer()) loadServer(); };

    function render() {
        if (!visible('view-form')) return;
        const now = Date.now(), server = onServer();
        const inStyle = (server ? serverSignals() : state.signals).filter(s => state.style === 'all' || styleOf(s) === state.style);
        const per = ms => window.Formations.stats(inStyle, ms, now);
        const sv = server ? window.MarketCore.stats(state.server && state.server.stats, state.style) : null;
        const [day, week, month, all] = server ? [sv[1], sv[7], sv[30], {}] : [per(DAY), per(7 * DAY), per(30 * DAY), per(Infinity)];
        document.getElementById('fmStats').innerHTML = Object.entries(TYPE_NAMES).map(([k, name]) =>
            `<tr><td>${name}${isExp(k) ? EXP_TAG : ''}</td>${statCell(day[k])}${statCell(week[k])}${statCell(month[k])}${statCell(all[k])}</tr>`).join('');

        const list = inStyle.filter(s => (state.type === 'all' || s.type === state.type) && (!state.onlyOpen || s.status === 'open')).slice().reverse();
        document.getElementById('fmBody').innerHTML = list.length
            ? list.map(s => `<tr data-sym="${esc(s.symbol)}" tabindex="0"><td>${esc(fmtTime(s.time))}</td><td>${esc(s.symbol.replace(/USDT$/, ''))}<span class="lv-mu"> /USDT</span></td>`
                + `<td>${esc(TYPE_NAMES[s.type])}${isExp(s.type) ? EXP_TAG : ''}<span class="lv-mu"> · ${esc(STYLES[styleOf(s)].tf + 'm')}</span></td><td class="${s.side === 'long' ? 'lv-up' : 'lv-dn'}">${s.side === 'long' ? 'LONG ▲' : 'SHORT ▼'}</td>`
                + `<td>$${esc(window.fmt(s.entry))}</td><td class="lv-dn">$${esc(window.fmt(s.stop))}</td><td class="lv-up">$${esc(window.fmt(s.take))}</td><td>${statusCell(s)}</td><td><button type="button" class="lv-btn" data-trade="${esc(s.symbol)}" data-side="${s.side}" title="Відкрити торгову панель з цією парою (ордер не надсилається)">🛒</button> <button type="button" class="lv-btn" data-ai="${esc(s.id)}" title="Розбір ШІ" aria-label="Розбір ШІ">🧠</button></td></tr>`).join('')
            : `<tr><td colspan="9" class="lv-empty">${inStyle.length ? 'Немає сигналів за цими фільтрами.' : server ? 'Сервер ще не має сигналів за цими фільтрами.' : 'Поки що формацій не знайдено. Детектор працює, поки відкрита сторінка: перший сигнал зʼявиться, коли закриється відповідна свічка.'}</td></tr>`;
        document.getElementById('fmCount').textContent = server ? `${list.length} останніх сигналів · Bybit, сервер 24/7` : `${list.length} з ${state.signals.length} сигналів`;
        document.querySelectorAll('#fmSrc [data-src]').forEach(b => { const on = b.dataset.src === state.src; b.classList.toggle('ch-on', on); b.setAttribute('aria-pressed', String(on)); });
        document.querySelectorAll('#view-form [data-local]').forEach(el => { el.hidden = server; });
        const note = document.getElementById('fmServer');
        note.hidden = !server;
        note.textContent = server ? serverNote(now) : '';
        note.classList.toggle('lv-warn', !!state.serverErr || serverStale(now));
    }

    function bind() {
        const type = document.getElementById('fmType'), open = document.getElementById('fmOpen'), sound = document.getElementById('fmSound');
        type.value = state.type; open.checked = state.onlyOpen; sound.checked = state.sound;
        type.innerHTML = '<option value="all">Усі</option>' + Object.entries(TYPE_NAMES).map(([k, v]) => `<option value="${k}">${esc(v)}</option>`).join('');
        type.value = state.type;
        type.addEventListener('change', () => { state.type = type.value; filtersChanged(); });
        const style = document.getElementById('fmStyle');
        style.value = state.style;
        style.addEventListener('change', () => { state.style = style.value; filtersChanged(); });
        document.querySelectorAll('#fmStyles input[data-style]').forEach(cb => {
            cb.checked = state.styles.includes(cb.dataset.style);
            cb.addEventListener('change', () => {
                state.styles = [...document.querySelectorAll('#fmStyles input[data-style]:checked')].map(x => x.dataset.style);
                save();
            });
        });
        open.addEventListener('change', () => { state.onlyOpen = open.checked; filtersChanged(); });
        document.getElementById('fmSrc').addEventListener('click', e => {
            const b = e.target.closest('[data-src]');
            if (b) { state.src = b.dataset.src; filtersChanged(); }
        });
        sound.addEventListener('change', () => { state.sound = sound.checked; save(); if (state.sound && window.beep) window.beep(660); });
        const body = document.getElementById('fmBody');
        body.addEventListener('click', e => {
            const ai = e.target.closest('[data-ai]'), sig = ai && [...serverSignals(), ...state.signals].find(s => String(s.id) === ai.dataset.ai);
            if (ai) { if (sig) window.scopeAi.open({ symbol: sig.symbol, tf: STYLES[styleOf(sig)].tf + 'm', name: TYPE_NAMES[sig.type], signal: { type: sig.type, side: sig.side, entry: sig.entry, stop: sig.stop, take: sig.take } }); return; }
            const t = e.target.closest('[data-trade]');
            if (t) return window.openTrade({ symbol: t.dataset.trade, side: t.dataset.side });
            const tr = e.target.closest('tr[data-sym]');
            if (tr) window.openFuturesChart(tr.dataset.sym);
        });
        body.addEventListener('keydown', e => { if (e.key === 'Enter') { const tr = e.target.closest('tr[data-sym]'); if (tr) window.openFuturesChart(tr.dataset.sym); } });
        document.getElementById('fmClear').addEventListener('click', () => {
            if (!window.confirm('Видалити всю історію формацій і статистику?')) return;
            state.signals = []; save(); render();
        });
    }

    function start() {
        load();
        loadServer = window.marketServer.watch(() => onServer() && visible('view-form'), fetchServer);
        bind();
        window.formationsScan = scan;        // використовується тестами
        window.formationSignals = () => state.signals.slice();   // підсвітка карток у «Графіках» (лише читання)
        window.renderForm = render;
        setInterval(scan, SCAN_MS);
        render();
    }

    window.addEventListener('DOMContentLoaded', start);
})();
