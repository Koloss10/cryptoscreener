// Вкладка «Симулятор»: прокрутка історії монети свічка за свічкою з паперовими угодами (sim-core.js).
// Свічки — публічна історія Binance Futures (запасна Bybit); графік той самий, що в сітці (масштаб, прокрутка, рівні).
// Плотності тих часів — із власної історії Scope (book-history.js: 12 монет Bybit, від 30.12.2026); для решти монет їх немає.
(function () {
    'use strict';

    const S = window.SimCore, C = window.ChartsCore;
    const $ = id => document.getElementById(id);
    const esc = s => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
    const DAY = 1440, FRESH_MIN = 3;
    const books = { sym: '', days: new Map() };         // доба → знімки стакана (Map) або null, поки вантажиться
    const state = { s: null, timer: null, speed: 2, busy: false, msg: '', sym: '', tf: '5m' };

    const pad = n => String(n).padStart(2, '0');
    const localInput = ms => { const d = new Date(ms); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`; };
    const when = ms => new Date(ms).toLocaleString('uk-UA', { day: '2-digit', month: '2-digit', year: '2-digit', hour: '2-digit', minute: '2-digit' });
    const pct = v => (v >= 0 ? '+' : '') + v.toFixed(2) + '%';

    async function fetchFrom(source, sym, tf, end) {
        const url = S.klineUrl(source, sym, tf, end);
        if (!url) throw new Error('невідома монета');
        const r = await fetch(url);
        if (!r.ok) throw new Error('HTTP ' + r.status);
        const c = C.parseKlines(source, await r.json());
        if (c.length < 20) throw new Error('замало історії');
        return c;
    }

    async function load() {
        if (state.busy) return;
        let sym = $('smSym').value.trim().toUpperCase();
        if (sym && !/USDT$/.test(sym)) sym += 'USDT';
        const tf = $('smTf').value, start = new Date($('smStart').value).getTime();
        if (!/^[A-Z0-9]{1,20}USDT$/.test(sym)) { state.msg = 'Вкажіть монету, наприклад BTC.'; render(); return; }
        if (!Number.isFinite(start) || start > Date.now() - 60000) { state.msg = 'Оберіть момент у минулому.'; render(); return; }
        pause();
        state.busy = true; state.msg = 'Завантажую історію…'; render();
        const end = S.windowEnd(start, tf, Date.now());
        try {
            let cs;
            try { cs = await fetchFrom('binance', sym, tf, end); } catch (e) { cs = await fetchFrom('bybit', sym, tf, end); }
            state.s = S.session(cs, start); state.sym = sym; state.tf = tf;
            state.msg = `${sym.replace(/USDT$/, '')}/USDT, ${tf}: ${cs.length} свічок. Натисніть ▶ або «Крок».`;
            const card = $('smCard');
            card.dataset.sym = sym; card.dataset.tf = tf; card.dataset.vk = 'sim|' + sym + '|' + tf + '|' + start;
        } catch (e) { state.msg = 'Не вдалося завантажити історію: ' + (e.message || e); state.s = null; }
        state.busy = false; render();
    }

    // Знімок стакана на кінець поточної свічки; потрібну добу читаємо, коли симулятор до неї дійшов
    function bookNow() {
        const H = window.bookHistory, c = state.s && S.current(state.s);
        if (!c || !H || !H.COINS.includes(state.sym)) return null;
        if (books.sym !== state.sym) { books.sym = state.sym; books.days = new Map(); }
        const m = Math.floor(c.time / 60000) + S.TFS[state.tf] - 1, d = Math.floor(m / DAY);
        for (const k of [d, d + 1]) if (k === d ? !books.days.has(k) : m % DAY > DAY * 0.8 && !books.days.has(k)) loadBooks(state.sym, k);
        const day = books.days.get(d);
        if (!day) return null;
        for (let k = 0; k <= FRESH_MIN; k++) if (day.has(m - k)) return day.get(m - k);
        return null;
    }
    async function loadBooks(sym, d) {
        const days = books.days;
        days.set(d, null);
        try { days.set(d, await window.bookHistory.load(sym, d * DAY, (d + 1) * DAY)); }
        catch (e) { days.set(d, new Map()); }                // без історії стакана симулятор працює, рядок під графіком про це скаже
        if (days === books.days) render();
    }
    const simWalls = () => { const b = bookNow(); return b ? b.w.filter(w => w[2] >= 8).map(([k, q]) => ({ side: k > 0 ? 'bid' : 'ask', price: Math.abs(k), usd: Math.abs(k) * q, eatMin: null })) : []; };
    function bookText() {
        if (!state.s) return '';
        if (!window.bookHistory || !window.bookHistory.COINS.includes(state.sym)) return 'Стакан: для цієї монети Scope історії не записує.';
        const b = bookNow(), k = v => '$' + (window.fmtK ? window.fmtK(v * 1000) : v + 'K');
        if (!b) return 'Стакан: на цей момент запису немає (Scope записує з 30.12.2026).';
        const half = b.s.length / 2, buy = b.s[half - 1], sell = b.s[b.s.length - 1], far = p => (Math.abs(p / b.p - 1) * 100).toFixed(2);
        return `Стакан Bybit: покупці ${k(buy)} (до −${far(b.f[0])} %) · продавці ${k(sell)} (до +${far(b.f[1])} %) · великих заявок ${simWalls().length}`;
    }

    function step(n) {
        if (!state.s) return;
        state.s = S.step(state.s, n);
        if (S.atEnd(state.s)) pause();
        render();
    }
    function play() {
        if (!state.s || state.timer) return;
        if (S.atEnd(state.s)) return;
        state.timer = setInterval(() => step(1), 1000 / state.speed);
        render();
    }
    function pause() { clearInterval(state.timer); state.timer = null; render(); }

    function trade(side) {
        if (!state.s) return;
        state.s = side === 'close' ? S.close(state.s) : S.open(state.s, side, $('smSl').value, $('smTp').value);
        render();
    }

    function render() {
        const view = $('view-sim');
        if (!view) return;
        $('smMsg').textContent = state.msg;
        const s = state.s, ready = !!s;
        ['smBack', 'smStep', 'smStep10', 'smPlay', 'smLong', 'smShort'].forEach(id => { $(id).disabled = !ready || state.busy; });
        $('smPlay').textContent = state.timer ? '⏸ Пауза' : '▶ Відтворити';
        $('smClose').disabled = !(s && s.pos);
        if (ready) { $('smLong').disabled = $('smShort').disabled = !!s.pos; }
        const c = s && S.current(s);
        $('smNow').textContent = c ? `${when(c.time)} · ціна ${window.fmt ? window.fmt(c.close) : c.close} · ${s.cursor - s.start} свічок від старту${S.atEnd(s) ? ' · кінець історії' : ''}` : '';
        $('smBook').textContent = bookText();
        const op = s && S.openPnl(s);
        $('smPos').textContent = s && s.pos ? `${s.pos.side === 'long' ? 'LONG' : 'SHORT'} від ${window.fmt ? window.fmt(s.pos.entry) : s.pos.entry}: ${pct(op)}` + (s.pos.slPct ? ` · стоп ${s.pos.slPct}%` : '') + (s.pos.tpPct ? ` · тейк ${s.pos.tpPct}%` : '') : 'Позиції немає.';
        $('smPos').className = 'lv-note ' + (op === null ? '' : op >= 0 ? 'lv-up' : 'lv-dn');
        const st = s ? S.stats(s.trades) : null;
        $('smStats').textContent = st && st.n ? `Угод ${st.n} · у плюсі ${st.wins} (${st.winrate.toFixed(0)}%) · разом ${pct(st.total)} без комісій` : '';
        $('smTrades').innerHTML = s && s.trades.length ? s.trades.slice().reverse().map(t => `<tr><td>${esc(when(t.openTime))}</td><td class="${t.side === 'long' ? 'lv-up' : 'lv-dn'}">${t.side === 'long' ? 'LONG' : 'SHORT'}</td>
<td>${esc(window.fmt ? window.fmt(t.entry) : t.entry)} → ${esc(window.fmt ? window.fmt(t.exit) : t.exit)}</td><td>${esc(t.why)}</td><td class="${t.pnl >= 0 ? 'lv-up' : 'lv-dn'}">${pct(t.pnl)}</td></tr>`).join('')
            : '<tr><td colspan="5" class="lv-empty">Угод ще немає.</td></tr>';
        if (!view.classList.contains('hidden') && window.ScopeCharts && ready) window.ScopeCharts.draw($('smCard'));
    }

    function bind() {
        $('smStart').value = localInput(Date.now() - 3 * 86400000);
        $('smSpeed').innerHTML = S.SPEEDS.map(v => `<option value="${v}"${v === state.speed ? ' selected' : ''}>${v} свічок/с</option>`).join('');
        $('smLoad').addEventListener('click', load);
        $('smPlay').addEventListener('click', () => (state.timer ? pause() : play()));
        $('smStep').addEventListener('click', () => step(1));
        $('smStep10').addEventListener('click', () => step(10));
        $('smBack').addEventListener('click', () => step(-1));
        $('smSpeed').addEventListener('change', e => { state.speed = +e.target.value; if (state.timer) { pause(); play(); } });
        $('smLong').addEventListener('click', () => trade('long'));
        $('smShort').addEventListener('click', () => trade('short'));
        $('smClose').addEventListener('click', () => trade('close'));
        if (window.ScopeCharts) {
            window.ScopeCharts.provide('sim', () => (state.s ? S.visible(state.s) : []), simWalls);
            window.ScopeCharts.bindGestures($('smChart'));
        }
        document.addEventListener('visibilitychange', () => { if (document.hidden) pause(); });
    }

    window.renderSim = render;
    window.leaveSim = pause;
    window.addEventListener('DOMContentLoaded', () => { if ($('view-sim') && S && C) { bind(); render(); } });
})();
