// Вкладка «Бот»: налаштування серверного бота Scope (supabase/functions/bot), увімкнення з підтвердженням і журнал подій (угоди й підсумки — bot-results.js).
// Читає свої рядки bot_settings / bot_events (RLS), зберігає лише через RPC bot_save (сервер вимагає 2FA).
// Бот торгує тільки на Bybit Demo / Binance Futures Testnet і лише коли ви його ввімкнули.
(function () {
    'use strict';

    const A = window.AssistCore;
    const $ = id => document.getElementById(id);
    const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, ch => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]));
    // Запобіжники (supabase/functions/bot/guards.mjs): 0 — вимкнено; межі однаково обрізає сервер
    const GUARDS = { coinDayMax: 0, stopsN: 0, stopsWinMin: 60, stopsPauseMin: 60, coinStopsN: 0, coinBlockMin: 240, btcMovePct: 0, btcWinMin: 15, marginCap: 0,
        tpFeeX: 0, stratN: 0, stratLoss: 2 };
    const FIELDS = ['deposit', 'riskPct', 'slNatr', 'rr', 'lev', 'maxOpen', 'dailyLossPct', 'ddPausePct', 'cooldownMin', 'maxHoldH', ...Object.keys(GUARDS)];
    const DEF = { exchange: 'bybit', symbols: ['BTCUSDT', 'ETHUSDT', 'SOLUSDT'], maxOpen: 1, dailyLossPct: 3, ddPausePct: 10, cooldownMin: 15, maxHoldH: 24, ...GUARDS, ...A.DEFAULTS };
    const STATS_DAYS = 30;
    const state = { auth: null, row: null, events: [], busy: false, msg: '', dirty: false, gen: 0 };
    const idNow = () => (state.row && state.row.bot_id) || null;        // null — бота ще немає (перше збереження його створить)
    // Чиї налаштування стратегій лежать у цьому браузері (bot-strat.js): інший бот → беремо лише збережене на сервері
    const OWNER = 'okavoBotDrafts';
    let owner = null;
    try { owner = +localStorage.getItem(OWNER) || null; } catch (e) { /* приватний режим: памʼятаємо до закриття сторінки */ }
    function takeOwner(id) {
        const other = !!(owner && id && owner !== id);
        owner = id || owner;
        try { if (id) localStorage.setItem(OWNER, String(id)); } catch (e) { /* див. вище */ }
        return other;
    }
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
        renderEvents();
    }

    async function load() {
        const c = sb();
        try { state.auth = window.scopeAuth ? await window.scopeAuth.status() : null; } catch (e) { state.auth = null; }
        if (!c || !state.auth || !state.auth.aal2) { if (window.mirror) window.mirror.hide(); if (window.botResults) window.botResults.hide(); if (window.botWatch) window.botWatch.hide(); if (window.botStop) window.botStop.hide(); if (window.botList) window.botList.hide(); render(); return; }
        const gen = ++state.gen;
        try {
            const row = await window.botList.load(c);          // список ботів і вибраний
            if (gen !== state.gen) return;
            const moved = !!(state.row && row && state.row.bot_id !== row.bot_id);
            state.row = row; state.dirty = false;
            if (moved) { state.events = []; if (window.botStratStats) window.botStratStats(null); }      // журнал і підсумки карток попереднього бота
            const id = idNow(), mine = q => (id ? q.eq('bot_id', id) : q), other = takeOwner(id);
            if (window.botResults) window.botResults.load(c, id);          // угоди й підсумки — окремо: збій там не заважає налаштуванням
            if (window.botWatch) window.botWatch.load(c, id);
            if (window.mirror) window.mirror.load(c);
            fillForm(state.row && state.row.settings);
            if (window.botBosFill) window.botBosFill(state.row && state.row.settings && state.row.settings.bos);
            if (window.botStratPause) window.botStratPause(state.row && state.row.strat_pause);      // автопауза збиткових стратегій
            if (window.botStratFill) window.botStratFill(state.row && state.row.settings && state.row.settings.strat, other);
            if (window.botStop) window.botStop.load(c, state.row);          // одразу: кнопки «Зупинити / Закрити» мають стосуватися показаного бота
            state.msg = ''; render();          // стан вибраного бота видно одразу, не чекаючи журналу
            // підсумки стратегій на картках (strat-stats.js): угоди зі стратегією за останні 30 днів і всі відкриті
            if (window.botStratStats) {
                const st = await mine(c.from('bot_trades').select('strategy,status,pnl,symbol,side,qty,entry,exit,fee')).not('strategy', 'is', null)
                    .gte('created_at', new Date(Date.now() - STATS_DAYS * 864e5).toISOString()).order('created_at', { ascending: false }).limit(1000);
                if (st.error) throw new Error(st.error.message);
                if (gen !== state.gen) return;
                window.botStratStats(st.data || []);
            }
            const ev = await mine(c.from('bot_events').select('kind,symbol,text,created_at')).order('created_at', { ascending: false }).limit(30);
            if (ev.error) throw new Error(ev.error.message);
            if (gen !== state.gen) return;
            state.events = ev.data || [];
            state.msg = '';
        } catch (e) { if (gen !== state.gen) return; state.msg = 'Не вдалося прочитати бота: ' + (e.message || e); }
        render();
    }

    async function save() {
        if (state.busy) return;
        const c = sb(); if (!c) return;
        const enabled = $('boOn').checked;
        const wasOn = !!(state.row && state.row.enabled), id = idNow();
        const settings = withBos(readForm());
        if (!settings.symbols.length) { state.msg = 'Вкажіть хоча б одну пару, наприклад BTC, ETH.'; render(); return; }
        if (enabled && !wasOn) {
            const s = A.normalizeSettings(settings);
            const ok = confirm(`Увімкнути бота? Він сам відкриватиме й закриватиме угоди на ${settings.exchange === 'bybit' ? 'Bybit Demo' : 'Binance Futures Testnet'} за парами ${settings.symbols.join(', ')}, ризик ≈ ${(s.deposit * s.riskPct / 100).toFixed(2)} USDT на угоду.`);
            if (!ok) { $('boOn').checked = false; return; }
        }
        state.busy = true; $('boSave').disabled = true; state.msg = 'Зберігаю…'; render();
        try {
            const r = await c.rpc('bot_save', { p_enabled: enabled, p_settings: settings, p_bot: id });
            if (r.error) throw new Error(rpcMsg(r.error));
            saved(id, enabled, settings); state.dirty = false;
            if (window.botStop) window.botStop.load(c, state.row);
            state.msg = enabled ? 'Збережено. Бот увімкнено.' : 'Збережено. Бот вимкнено: нових угод не буде, відкриті супроводжуються до стопа або тейку.';
        } catch (e) { state.msg = 'Не збережено: ' + (e.message || e); $('boOn').checked = wasOn; }
        finally { state.busy = false; $('boSave').disabled = false; render(); }
        if (!id && !state.dirty) { const msg = state.msg; await load(); state.msg = msg; render(); }      // перше збереження створило бота: дізнаємось його номер
    }

    // Збережено на сервері: оновити рядок і перемикач ботів
    // (id — бот, якого зберігали: поки сервер відповідав, могли перемкнути на іншого)
    function saved(id, enabled, settings) {
        if (idNow() === id) state.row = { ...(state.row || {}), enabled, settings };
        if (window.botList && id) window.botList.patch(id, { enabled, settings });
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
        const known = window.BotListCore && window.BotListCore.errText(m);
        if (known) return known + '.';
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
        const settings = { ...base, [key]: cfg }, id = idNow();
        state.busy = true;
        try {
            const r = await c.rpc('bot_save', { p_enabled: enabled, p_settings: settings, p_bot: id });
            if (r.error) throw new Error(rpcMsg(r.error));
            saved(id, enabled, settings);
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
            const r = await c.rpc('bot_resume', { p_bot: idNow() });
            if (r.error) throw new Error(rpcMsg(r.error));
            msg = 'Паузу знято.';
        } catch (e) { msg = 'Паузу не знято: ' + (e.message || e); }
        finally { state.busy = false; $('boResume').disabled = false; }
        await load();
        state.msg = msg; render();
    }

    // «Відновити» на картці стратегії, яку зупинила автопауза: збитки рахуються з цієї хвилини
    async function resumeStrat(id) {
        const c = sb(), name = window.BotResultsCore.nameOf(id);
        if (!c || state.busy) return;
        if (!confirm(`Відновити «${name}»? Вона знову відкриватиме угоди, її збитки рахуватимуться з цієї хвилини.`)) return;
        state.busy = true;
        let msg = `«${name}» відновлено.`, bad = false;
        try {
            const r = await c.rpc('bot_strat_resume', { p_strategy: id, p_bot: idNow() });
            if (r.error) throw new Error(rpcMsg(r.error));
        } catch (e) { msg = `«${name}» не відновлено: ${e.message || e}`; bad = true; }
        finally { state.busy = false; }
        await load();
        if (window.botStop) window.botStop.say(msg, bad);
    }

    // «Увімкнути знову» (bot-stop.js): налаштування — як збережено на сервері, незбережена форма не враховується
    async function turnOn() {
        const c = sb();
        if (!c || state.busy || !state.row) return;
        const where = state.row.settings && state.row.settings.exchange === 'binance' ? 'Binance Futures Testnet' : 'Bybit Demo';
        if (!confirm(`Увімкнути бота? Він знову сам відкриватиме угоди на ${where} за збереженими налаштуваннями.`)) return;
        state.busy = true;
        let msg = 'Бота увімкнено.', bad = false;
        try {
            const r = await c.rpc('bot_save', { p_enabled: true, p_settings: state.row.settings || {}, p_bot: idNow() });
            if (r.error) throw new Error(rpcMsg(r.error));
        } catch (e) { msg = 'Не ввімкнено: ' + (e.message || e); bad = true; }
        finally { state.busy = false; }
        await load();
        if (window.botStop) window.botStop.say(msg, bad);
    }
    window.botTurnOn = turnOn;
    window.botRpcMsg = rpcMsg;

    function bind() {
        $('boSave').addEventListener('click', save);
        $('boResume').addEventListener('click', resume);
        $('boReload').addEventListener('click', load);
        $('view-bot').addEventListener('click', e => { const b = e.target.closest('[data-strat-resume]'); if (b) resumeStrat(b.dataset.stratResume); });
        $('boForm').addEventListener('input', () => { state.dirty = true; render(); });
        document.querySelectorAll('[data-go-trade]').forEach(b => b.addEventListener('click', () => window.openTab('trade', $('nav-trade'))));
    }

    window.botDirty = () => state.dirty || !!(window.botOwnDirty && window.botOwnDirty());
    window.renderBot = load;
    window.addEventListener('DOMContentLoaded', () => { if ($('view-bot')) { bind(); fillForm(null); } });
})();
