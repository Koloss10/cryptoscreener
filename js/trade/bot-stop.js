// Кнопки «Зупинити й чекати» / «Закрити зараз» / «Увімкнути знову»: угорі вкладки «Бот» і на картках стратегій.
// Сторінка лише залишає прохання (RPC bot_stop, сервер вимагає 2FA); закриває угоди бот на сервері (supabase/functions/bot).
// Прибуток зараз — позиції біржі через функцію exchange (лише читання). Логіка — bot-stop-core.js.
// Викликає bot.js: window.botStop.load(client, рядок налаштувань), hide(); картки — window.botStop.card(id, live).
(function () {
    'use strict';

    const K = window.BotStopCore, R = window.BotResultsCore;
    const $ = id => document.getElementById(id);
    const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, ch => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]));
    const POLL_MS = 15e3, POS_TIMEOUT_MS = 12e3;
    const st = { c: null, row: null, trades: null, pos: null, busy: false, msg: '', bad: false, timer: 0, ask: undefined, gen: 0 };

    const list = strat => K.rows(st.trades, st.pos, strat);
    const botId = () => (st.row && st.row.bot_id) || null, mine = q => (botId() ? q.eq('bot_id', botId()) : q);   // угоди лише цього бота
    const exNow = () => (st.row && st.row.settings && st.row.settings.exchange === 'binance' ? 'binance' : 'bybit');
    const cls = v => (v > 0 ? 'up' : v < 0 ? 'dn' : '');
    const btn = (act, strat, text, off) => `<button type="button" class="lv-btn${act === 'close' ? ' lv-sell' : ''}" data-stop="${act}"${strat ? ` data-strat="${esc(strat)}"` : ''}${off || st.busy ? ' disabled' : ''}>${text}</button>`;

    function inner(id, live) {
        const l = list(id), wait = K.closing(l, Date.now(), exNow());
        if (!st.trades || (!live && !l.length)) return '';
        return `<p class="st-note">${esc(K.headline(l))}</p>${wait ? `<p class="bs-wait" role="status">${esc(wait)}</p>` : ''}
<div class="bs-btns">${live ? btn('wait', id, 'Зупинити й чекати') : ''}${btn('close', id, 'Закрити зараз', l.every(x => x.closing))}</div>`;
    }

    function draw() {
        const on = !!(st.row && st.row.enabled), l = list();
        $('bsRoot').hidden = !st.row;
        const s = K.sum(l);
        $('bsHead').innerHTML = !st.trades ? 'Угоди не прочитано.' : s.known === s.n && s.n
            ? `Відкрито: ${K.deals(s.n)}, зараз <b class="${cls(s.pnl)}">${esc(K.money(s.pnl))}</b>` : esc(K.headline(l));
        $('bsNote').textContent = on ? 'Зупинити й чекати: нових угод не буде, відкриті бот доведе до стопа або тейка.'
            : `Бота зупинено: нових угод немає.${l.length ? ' Відкриті він веде далі.' : ''}`;
        const wait = K.closing(l, Date.now(), exNow());
        $('bsWait').hidden = !wait; $('bsWait').textContent = wait;
        $('bsBtns').innerHTML = (on ? btn('wait', '', 'Зупинити й чекати') : btn('on', '', 'Увімкнути знову'))
            + (on || l.length ? btn('close', '', 'Закрити зараз', !st.trades || l.every(x => x.closing)) : '');
        $('bsMsg').textContent = st.msg; $('bsMsg').classList.toggle('lv-warn', st.bad);
        document.querySelectorAll('[data-bs]').forEach(el => { el.innerHTML = inner(el.dataset.bs, el.dataset.on === '1'); });
        clearTimeout(st.timer);
        if (l.some(x => x.closing)) st.timer = setTimeout(poll, POLL_MS);
    }

    async function readTrades() {
        const r = await mine(st.c.from('bot_trades').select('id,symbol,side,status,strategy,exchange,close_req,created_at')).in('status', ['open', 'opening']).order('id', { ascending: false }).limit(200);
        if (r.error) throw new Error(r.error.message);
        return r.data || [];
    }
    // Позиції біржі, на якій відкрито угоди; збій — прибуток «невідомий», кнопки працюють
    async function readPos(trades) {
        const ex = exNow(), open = R.opened(trades).filter(t => (t.exchange || 'bybit') === ex);
        if (!open.length) return null;
        try {
            const late = new Promise((_, no) => setTimeout(() => no(new Error('timeout')), POS_TIMEOUT_MS));
            const r = await Promise.race([st.c.functions.invoke('exchange', { body: { exchange: ex, action: 'positions' } }), late]);
            if (r.error || !r.data || !Array.isArray(r.data.positions)) return null;
            const mine = new Set(open.map(t => t.symbol));
            return Object.fromEntries(r.data.positions.filter(p => mine.has(p.symbol)).map(p => [p.symbol, { pnl: p.pnl }]));
        } catch (e) { return null; }
    }
    async function refresh() {
        const gen = ++st.gen;
        let trades;
        try { trades = await readTrades(); } catch (e) { if (gen === st.gen) { st.trades = null; st.msg = 'Не вдалося прочитати угоди: ' + (e.message || e); st.bad = true; draw(); } return; }
        if (gen !== st.gen) return;
        st.trades = trades; draw();
        const pos = await readPos(trades);
        if (gen === st.gen) { st.pos = pos; draw(); }
    }
    // Поки щось закривається: дочекались — перечитуємо всю вкладку (результати, стан)
    async function poll() {
        if (document.hidden || $('view-bot').classList.contains('hidden') || $('bsDlg').open || st.busy) { st.timer = setTimeout(poll, POLL_MS); return; }
        const was = list().filter(x => x.closing).length;
        await refresh();
        if (st.trades && list().filter(x => x.closing).length < was) {
            const left = list().some(x => x.closing);
            if (window.botResults) window.botResults.load(st.c, botId());
            if (!left) { st.msg = 'Закрито. Результат — у «Результатах» нижче.'; st.bad = false; draw(); }
        }
    }

    async function load(c, row) {
        const other = !st.row || !row || st.row.bot_id !== row.bot_id;      // інший бот: угоди попереднього не показуємо
        Object.assign(st, { c, row: row || null, ...(other ? { trades: null, pos: null, msg: '' } : {}) });
        draw();
        if (st.row) await refresh();
    }

    const nameOf = id => (id ? `«${R.nameOf(id)}»` : 'бота');
    async function stop(close, strat) {
        if (st.busy || !st.c) return;
        st.busy = true; st.msg = 'Надсилаю…'; st.bad = false; draw();
        let msg = '', bad = false;
        try {
            const r = await st.c.rpc('bot_stop', { p_close: close, p_strategy: strat || null, p_bot: botId() });
            if (r.error) throw new Error(window.botRpcMsg ? window.botRpcMsg(r.error) : r.error.message);
            msg = `Зупинено ${nameOf(strat)}: нових угод не буде.${close ? '' : ' Відкриті бот веде далі.'}`;
        } catch (e) { msg = `Не вдалося зупинити ${nameOf(strat)}: ${e.message || e}`; bad = true; }
        st.busy = false; st.msg = msg; st.bad = bad;
        await window.renderBot();           // стан, картки й угоди — як на сервері
    }

    function ask(strat) {
        st.ask = strat || undefined;
        const l = list(st.ask).filter(x => !x.closing);
        $('bsTitle').textContent = strat ? `Закрити угоди ${nameOf(strat)}?` : 'Закрити всі угоди бота?';
        $('bsList').innerHTML = l.map(x => `<li><b>${esc(x.coin)}</b><span>${esc(x.side)}<small>${esc(x.name)}</small></span><strong class="${cls(x.pnl)}">${esc(K.money(x.pnl))}</strong></li>`).join('');
        $('bsYes').textContent = `Так, закрити (${l.length})`;
        $('bsWhat').textContent = strat ? 'Стратегія більше не відкриватиме угод. Решта стратегій торгує далі.' : 'Бот зупиниться й нових угод не відкриватиме.';
        $('bsDlg').showModal();
        $('bsNo').focus();
    }

    function click(e) {
        const b = e.target.closest('[data-stop]');
        if (!b || b.disabled) return;
        const strat = b.dataset.strat || '', act = b.dataset.stop;
        if (act === 'wait') stop(false, strat);
        if (act === 'close') ask(strat);
        if (act === 'on' && window.botTurnOn) window.botTurnOn();
    }

    window.botStop = {
        load,
        hide: () => { st.gen++; clearTimeout(st.timer); Object.assign(st, { row: null, trades: null, pos: null, msg: '' }); if ($('bsRoot')) draw(); },
        say: (msg, bad) => { st.msg = msg; st.bad = !!bad; draw(); },
        card: (id, live) => `<div class="bs-card" data-bs="${esc(id)}" data-on="${live ? 1 : 0}">${inner(id, live)}</div>`,
    };
    window.addEventListener('DOMContentLoaded', () => {
        if (!$('bsRoot')) return;
        $('view-bot').addEventListener('click', click);
        $('bsNo').addEventListener('click', () => $('bsDlg').close());
        $('bsYes').addEventListener('click', () => { $('bsDlg').close(); stop(true, st.ask); });
    });
})();
