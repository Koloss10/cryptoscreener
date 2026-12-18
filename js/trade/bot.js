// Вкладка «Бот»: налаштування серверного бота Scope (supabase/functions/bot), увімкнення з підтвердженням і журнал угод.
// Читає свої рядки bot_settings / bot_trades (RLS), зберігає лише через RPC bot_save (сервер вимагає 2FA).
// Бот торгує тільки на Bybit Demo / Binance Futures Testnet і лише коли ви його ввімкнули.
(function () {
    'use strict';

    const A = window.AssistCore;
    const $ = id => document.getElementById(id);
    const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, ch => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]));
    const FIELDS = ['deposit', 'riskPct', 'slNatr', 'rr', 'lev', 'maxOpen', 'dailyLossPct', 'cooldownMin', 'maxHoldH'];
    const DEF = { exchange: 'bybit', symbols: ['BTCUSDT', 'ETHUSDT', 'SOLUSDT'], maxOpen: 1, dailyLossPct: 3, cooldownMin: 15, maxHoldH: 24, ...A.DEFAULTS };
    const state = { auth: null, row: null, trades: [], busy: false, msg: '' };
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

    function render() {
        const a = state.auth;
        const ok = !!(a && a.signedIn && a.aal2);
        $('boGate').hidden = ok;
        $('boMain').hidden = !ok;
        $('boGo').hidden = ok;
        $('boGate').textContent = !a || !a.signedIn ? 'Увійдіть в акаунт Scope у вкладці «Торгівля», щоб налаштувати бота.' : 'Підтвердіть 2FA у вкладці «Торгівля»: без неї бот не налаштовується.';
        if (!ok) return;
        const on = !!(state.row && state.row.enabled);
        $('boState').textContent = on ? 'Увімкнено' : 'Вимкнено';
        $('boState').dataset.s = on ? 'live' : 'connecting';
        $('boOn').checked = on;
        $('boLast').textContent = state.row && state.row.last_run_at
            ? `Останній запуск: ${new Date(state.row.last_run_at).toLocaleString('uk-UA')}. ${state.row.last_note || ''}`
            : 'Сервер бота ще не запускався для вас.';
        $('boMsg').textContent = state.msg;
        const s = A.normalizeSettings(readForm());
        $('boRisk').textContent = `Ризик на угоду ≈ ${(s.deposit * s.riskPct / 100).toFixed(2)} USDT (${s.riskPct}% від ${s.deposit} USDT).`;
        renderTrades();
    }

    async function load() {
        const c = sb();
        try { state.auth = window.scopeAuth ? await window.scopeAuth.status() : null; } catch (e) { state.auth = null; }
        if (!c || !state.auth || !state.auth.aal2) { render(); return; }
        try {
            const r = await c.from('bot_settings').select('enabled,settings,last_run_at,last_note').limit(1);
            if (r.error) throw new Error(r.error.message);
            state.row = (r.data && r.data[0]) || null;
            fillForm(state.row && state.row.settings);
            if (window.botBosFill) window.botBosFill(state.row && state.row.settings && state.row.settings.bos);
            const t = await c.from('bot_trades').select('symbol,side,status,notional,lev,entry,sl,tp,exit,pnl,reason,created_at').order('created_at', { ascending: false }).limit(20);
            if (t.error) throw new Error(t.error.message);
            state.trades = t.data || [];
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
            if (r.error) throw new Error(/mfa/i.test(r.error.message) ? 'потрібна 2FA' : r.error.message);
            state.row = { ...(state.row || {}), enabled, settings };
            state.msg = enabled ? 'Збережено. Бот увімкнено.' : 'Збережено. Бот вимкнено: нових угод не буде, відкриті супроводжуються до стопа або тейку.';
        } catch (e) { state.msg = 'Не збережено: ' + (e.message || e); $('boOn').checked = wasOn; }
        finally { state.busy = false; $('boSave').disabled = false; render(); }
    }

    // Збережена стратегія «Злам структури» (bot-bos.js) не губиться, коли зберігають основні налаштування
    function withBos(o) {
        const bos = state.row && state.row.settings && state.row.settings.bos;
        return bos ? { ...o, bos } : o;
    }

    // Зберегти лише стратегію «Злам структури»: решта налаштувань і стан «увімкнено» — як збережено на сервері
    window.botSaveBos = async cfg => {
        const c = sb();
        if (!c || state.busy) throw new Error('спершу увійдіть і підтвердіть 2FA');
        const enabled = !!(state.row && state.row.enabled);
        const base = state.row && state.row.settings ? state.row.settings : readForm();
        const settings = { ...base, bos: cfg };
        state.busy = true;
        try {
            const r = await c.rpc('bot_save', { p_enabled: enabled, p_settings: settings });
            if (r.error) throw new Error(/mfa/i.test(r.error.message) ? 'потрібна 2FA' : r.error.message);
            state.row = { ...(state.row || {}), enabled, settings };
        } finally { state.busy = false; }
    };

    function bind() {
        $('boSave').addEventListener('click', save);
        $('boReload').addEventListener('click', load);
        $('boForm').addEventListener('input', () => render());
        document.querySelectorAll('[data-go-trade]').forEach(b => b.addEventListener('click', () => window.openTab('trade', $('nav-trade'))));
    }

    window.renderBot = load;
    window.addEventListener('DOMContentLoaded', () => { if ($('view-bot')) { bind(); fillForm(null); } });
})();
