// Вкладка «Бот»: налаштування серверного бота Scope (supabase/functions/bot), увімкнення з підтвердженням і журнал угод.
// Читає свої рядки bot_settings / bot_trades (RLS), зберігає лише через RPC bot_save (сервер вимагає 2FA).
// Бот торгує тільки на Bybit Demo / Binance Futures Testnet і лише коли ви його ввімкнули.
(function () {
    'use strict';

    const A = window.AssistCore;
    const $ = id => document.getElementById(id);
    const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, ch => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]));
    // Запобіжники (supabase/functions/bot/guards.mjs): 0 — вимкнено; межі однаково обрізає сервер
    const GUARDS = { coinDayMax: 0, stopsN: 0, stopsWinMin: 60, stopsPauseMin: 60, coinStopsN: 0, coinBlockMin: 240, btcMovePct: 0, btcWinMin: 15, marginCap: 0 };
    const FIELDS = ['deposit', 'riskPct', 'slNatr', 'rr', 'lev', 'maxOpen', 'dailyLossPct', 'ddPausePct', 'cooldownMin', 'maxHoldH', ...Object.keys(GUARDS)];
    const DEF = { exchange: 'bybit', symbols: ['BTCUSDT', 'ETHUSDT', 'SOLUSDT'], maxOpen: 1, dailyLossPct: 3, ddPausePct: 10, cooldownMin: 15, maxHoldH: 24, ...GUARDS, ...A.DEFAULTS };
    const STATS_DAYS = 30;
    const state = { auth: null, row: null, trades: [], events: [], busy: false, msg: '' };
    const sb = () => window.scopeAuth && window.scopeAuth.client && window.scopeAuth.client();

    // Форма → налаштування для bot_save (сервер однаково обрізає до безпечних меж)
    function readForm() {
        const o = { exchange: $('boEx').value === 'binance' ? 'binance' : 'bybit' };
        o.symbols = $('boSyms').value.split(/[\s,;]+/).map(x => x.trim().toUpperCase()).filter(Boolean)
            .map(x => (/USDT$/.test(x) ? x : x + 'USDT')).filter(x => /^[A-Z0-9]{2,20}USDT$/.test(x)).slice(0, 10);
        for (const k of FIELDS) { const v = parseFloat($('bo_' + k).value); if (Number.isFinite(v)) o[k] = v; }
        return o;
    }

    function fillForm(s) {
        const v = { ...DEF, ...(s || {}) };
        $('boEx').value = v.exchange === 'binance' ? 'binance' : 'bybit';
        $('boSyms').value = (Array.isArray(v.symbols) ? v.symbols : DEF.symbols).map(x => x.replace(/USDT$/, '')).join(', ');
        for (const k of FIELDS) $('bo_' + k).value = v[k];
    }

    function renderTrades() {
        const rows = state.trades;
        if (!rows.length) { $('boTrades').innerHTML = '<p class="lv-empty">Угод бота ще немає.</p>'; return; }
        const st = { opening: 'вхід…', open: 'відкрита', closed: 'закрита', failed: 'не відбулась' };
        const why = { sl: 'стоп', tp: 'тейк', time: 'час', external: 'поза ботом' };
        $('boTrades').innerHTML = `<div class="lv-wrap"><table class="lv-table"><thead><tr><th>Пара</th><th>Напрям</th><th>Сума</th><th>Вхід</th><th>Стоп / тейк</th><th>Стан</th><th>P&amp;L, USDT</th></tr></thead><tbody>${rows.map(t => `<tr>
<td>${esc(String(t.symbol).replace(/USDT$/, ''))}</td><td class="${t.side === 'long' ? 'lv-up' : 'lv-dn'}">${t.side === 'long' ? 'LONG' : 'SHORT'}</td>
<td>${esc(t.notional)} · ${esc(t.lev)}×</td><td>${t.entry ? esc(window.fmt ? window.fmt(+t.entry) : t.entry) : '—'}</td>
<td>${t.sl ? esc((+t.sl).toPrecision(6)) : '—'} / ${t.tp ? esc((+t.tp).toPrecision(6)) : '—'}</td>
<td>${esc(st[t.status] || t.status)}${t.reason ? ' · ' + esc(why[t.reason] || t.reason) : ''}</td>
<td class="${+t.pnl >= 0 ? 'lv-up' : 'lv-dn'}">${t.pnl === null || t.pnl === undefined ? '—' : (+t.pnl).toFixed(2)}</td></tr>`).join('')}</tbody></table></div>`;
    }

    const EV_ICON = { trade: '•', pause: '⏸', resume: '▶', error: '⚠' };
    function renderEvents() {
        const rows = state.events;
        $('boEvents').innerHTML = rows.length
            ? rows.map(e => `<li class="bo-ev" data-k="${esc(e.kind)}"><span class="bo-ev-i" aria-hidden="true">${EV_ICON[e.kind] || '•'}</span><time datetime="${esc(e.created_at)}">${esc(new Date(e.created_at).toLocaleString('uk-UA', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' }))}</time><span>${esc(e.text)}</span></li>`).join('')
            : '<li class="lv-empty">Подій ще немає.</li>';
    }

    function render() {
        const a = state.auth;
        const ok = !!(a && a.signedIn && a.aal2);
        $('boGate').hidden = ok;
        $('boMain').hidden = !ok;
        $('boGo').hidden = ok;
        $('boGate').textContent = !a || !a.signedIn ? 'Увійдіть в акаунт Scope у вкладці «Торгівля», щоб налаштувати бота.' : 'Підтвердіть 2FA у вкладці «Торгівля»: без неї бот не налаштовується.';
        if (!ok) return;
        const on = !!(state.row && state.row.enabled);
        const paused = !!(state.row && state.row.paused_at);
        $('boState').textContent = paused ? 'Пауза' : on ? 'Увімкнено' : 'Вимкнено';
        $('boState').dataset.s = paused ? 'error' : on ? 'live' : 'connecting';
        $('boPause').hidden = !paused;
        if (paused) $('boPauseText').textContent = `${state.row.pause_note || 'Бот на паузі через просадку.'} Нових угод немає, відкриті бот супроводжує. «Відновити» — просадка рахуватиметься заново з цієї хвилини.`;
        $('boOn').checked = on;
        $('boLast').textContent = state.row && state.row.last_run_at
            ? `Останній запуск: ${new Date(state.row.last_run_at).toLocaleString('uk-UA')}. ${state.row.last_note || ''}`
            : 'Сервер бота ще не запускався для вас.';
        $('boMsg').textContent = state.msg;
        const s = A.normalizeSettings(readForm());
        $('boRisk').textContent = `Ризик на угоду ≈ ${(s.deposit * s.riskPct / 100).toFixed(2)} USDT (${s.riskPct}% від ${s.deposit} USDT).`;
        renderTrades();
        renderEvents();
    }

    async function load() {
        const c = sb();
        try { state.auth = window.scopeAuth ? await window.scopeAuth.status() : null; } catch (e) { state.auth = null; }
        if (!c || !state.auth || !state.auth.aal2) { render(); return; }
        try {
            const r = await c.from('bot_settings').select('enabled,settings,last_run_at,last_note,paused_at,pause_note').limit(1);
            if (r.error) throw new Error(r.error.message);
            state.row = (r.data && r.data[0]) || null;
            fillForm(state.row && state.row.settings);
            if (window.botBosFill) window.botBosFill(state.row && state.row.settings && state.row.settings.bos);
            if (window.botStratFill) window.botStratFill(state.row && state.row.settings && state.row.settings.strat, true);
            const t = await c.from('bot_trades').select('symbol,side,status,notional,lev,entry,sl,tp,exit,pnl,reason,created_at').order('created_at', { ascending: false }).limit(20);
            if (t.error) throw new Error(t.error.message);
            state.trades = t.data || [];
            // підсумки стратегій на картках (strat-stats.js): угоди зі стратегією за останні 30 днів і всі відкриті
            if (window.botStratStats) {
                const st = await c.from('bot_trades').select('strategy,status,pnl,symbol').not('strategy', 'is', null)
                    .gte('created_at', new Date(Date.now() - STATS_DAYS * 864e5).toISOString()).order('created_at', { ascending: false }).limit(1000);
                if (st.error) throw new Error(st.error.message);
                window.botStratStats(st.data || []);
            }
            const ev = await c.from('bot_events').select('kind,symbol,text,created_at').order('created_at', { ascending: false }).limit(30);
            if (ev.error) throw new Error(ev.error.message);
            state.events = ev.data || [];
            state.msg = '';
        } catch (e) { state.msg = 'Не вдалося прочитати бота: ' + (e.message || e); }
        render();
    }

    async function save() {
        if (state.busy) return;
        const c = sb(); if (!c) return;
        const enabled = $('boOn').checked;
        const wasOn = !!(state.row && state.row.enabled);
        const settings = withBos(readForm());
        if (!settings.symbols.length) { state.msg = 'Вкажіть хоча б одну пару, наприклад BTC, ETH.'; render(); return; }
        if (enabled && !wasOn) {
            const s = A.normalizeSettings(settings);
            const ok = confirm(`Увімкнути бота? Він сам відкриватиме й закриватиме угоди на ${settings.exchange === 'bybit' ? 'Bybit Demo' : 'Binance Futures Testnet'} за парами ${settings.symbols.join(', ')}, ризик ≈ ${(s.deposit * s.riskPct / 100).toFixed(2)} USDT на угоду.`);
            if (!ok) { $('boOn').checked = false; return; }
        }
        state.busy = true; $('boSave').disabled = true; state.msg = 'Зберігаю…'; render();
        try {
            const r = await c.rpc('bot_save', { p_enabled: enabled, p_settings: settings });
            if (r.error) throw new Error(rpcMsg(r.error));
            state.row = { ...(state.row || {}), enabled, settings };
            state.msg = enabled ? 'Збережено. Бот увімкнено.' : 'Збережено. Бот вимкнено: нових угод не буде, відкриті супроводжуються до стопа або тейку.';
        } catch (e) { state.msg = 'Не збережено: ' + (e.message || e); $('boOn').checked = wasOn; }
        finally { state.busy = false; $('boSave').disabled = false; render(); }
    }

    // Збережені стратегії («Злам структури» — bot-bos.js, каталог — bot-strat.js) не губляться, коли зберігають основні налаштування
    function withBos(o) {
        const st = (state.row && state.row.settings) || {};
        return { ...o, ...(st.bos ? { bos: st.bos } : {}), ...(st.strat ? { strat: st.strat } : {}) };
    }

    // Без входу запит іде з публічним ключем, і база відповідає «permission denied for function bot_save».
    // Тому перед збереженням стратегії перевіряємо вхід і 2FA самі й пишемо зрозуміло, що зробити.
    const NEED_SIGNIN = 'спершу увійдіть в акаунт Scope: кнопка «Перейти до входу й ключів» угорі цієї вкладки, потім підтвердіть 2FA.';
    const NEED_MFA = 'підтвердіть 2FA у вкладці «Торгівля» (кнопка «Перейти до входу й ключів» угорі цієї вкладки).';
    function rpcMsg(e) {
        const m = (e && e.message) || String(e);
        if (/mfa/i.test(m)) return 'потрібна 2FA: ' + NEED_MFA;
        if (/bad settings/i.test(m)) return 'налаштувань забагато для сервера: скоротіть списки монет або фільтри на картках стратегій.';
        if ((e && (e.code === '42501' || e.code === 'PGRST301')) || /permission denied|not authenticated|jwt/i.test(m)) return NEED_SIGNIN;
        return m;
    }

    // Зберегти лише одну частину налаштувань (bos або strat): решта і стан «увімкнено» — як збережено на сервері
    const savePart = key => async cfg => {
        const c = sb();
        if (!c) throw new Error('бібліотека входу не завантажилась, перезавантажте сторінку');
        if (state.busy) throw new Error('попереднє збереження ще триває, спробуйте за мить');
        let a = null;
        try { a = window.scopeAuth ? await window.scopeAuth.status() : null; } catch (e) { a = null; }
        if (!a || !a.signedIn) throw new Error(NEED_SIGNIN);
        if (!a.aal2) throw new Error(NEED_MFA);
        // Вхід зроблено вже після відкриття вкладки: спершу читаємо збережене з сервера, щоб не затерти інші стратегії
        if (!state.auth || !state.auth.aal2) { await load(); throw new Error('налаштування бота щойно прочитано з сервера, увімкніть ще раз.'); }
        const enabled = !!(state.row && state.row.enabled);
        const base = state.row && state.row.settings ? state.row.settings : readForm();
        const settings = { ...base, [key]: cfg };
        state.busy = true;
        try {
            const r = await c.rpc('bot_save', { p_enabled: enabled, p_settings: settings });
            if (r.error) throw new Error(rpcMsg(r.error));
            state.row = { ...(state.row || {}), enabled, settings };
        } finally { state.busy = false; }
    };
    window.botSaveBos = savePart('bos');
    window.botSaveStrat = savePart('strat');

    // Зняти паузу на просадці (сервер вимагає 2FA і починає відлік просадки заново)
    async function resume() {
        const c = sb();
        if (!c || state.busy) return;
        if (!confirm('Зняти паузу? Бот знову відкриватиме угоди, просадка рахуватиметься з цієї хвилини.')) return;
        state.busy = true; $('boResume').disabled = true;
        let msg;
        try {
            const r = await c.rpc('bot_resume');
            if (r.error) throw new Error(rpcMsg(r.error));
            msg = 'Паузу знято.';
        } catch (e) { msg = 'Паузу не знято: ' + (e.message || e); }
        finally { state.busy = false; $('boResume').disabled = false; }
        await load();
        state.msg = msg; render();
    }

    function bind() {
        $('boSave').addEventListener('click', save);
        $('boResume').addEventListener('click', resume);
        $('boReload').addEventListener('click', load);
        $('boForm').addEventListener('input', () => render());
        document.querySelectorAll('[data-go-trade]').forEach(b => b.addEventListener('click', () => window.openTab('trade', $('nav-trade'))));
    }

    window.renderBot = load;
    window.addEventListener('DOMContentLoaded', () => { if ($('view-bot')) { bind(); fillForm(null); } });
})();
