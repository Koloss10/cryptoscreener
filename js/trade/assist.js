// «Торговий помічник» у вкладці «Монети» (кнопка «🤖 Помічник» над графіком): для монети показує сигнал (assist-core.js) і план угоди за ризиком,
// а кнопка лише заповнює форму у «Торгівлі» (пара, напрям, сума, плече). Ордер надсилає людина: вхід, 2FA,
// натискання й підтвердження, як і раніше. Нічого не торгує сам; налаштування — лише в цьому браузері.
(function () {
    'use strict';

    const A = window.AssistCore;
    const STORE_KEY = 'okavo_scope_assist_v1';
    const $ = id => document.getElementById(id);
    let settings = load();
    let sym = null;

    function load() {
        try { return A.normalizeSettings(JSON.parse(localStorage.getItem(STORE_KEY) || 'null')); }
        catch (e) { return A.normalizeSettings(null); }
    }
    function save() { try { localStorage.setItem(STORE_KEY, JSON.stringify(settings)); } catch (e) { /* приватний режим */ } }
    const esc = s => String(s).replace(/[&<>"']/g, ch => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]));
    const price = v => (window.fmt ? window.fmt(v) : String(v));
    const rowFor = s => ((window.liveFeed && window.liveFeed.getRows && window.liveFeed.getRows()) || []).find(r => r.symbol === s) || null;

    function render() {
        if (!sym) return;
        const r = rowFor(sym);
        const sig = A.signalFor(r);
        const side = sig.side;
        const plan = side && r ? A.planTrade({ side, price: r.price, natr: r.natr5, settings }) : null;
        $('asTitle').textContent = `🤖 Помічник: ${sym.replace(/USDT$/, '')}/USDT`;
        $('asSignal').innerHTML = (side
            ? `<b class="${side === 'long' ? 'lv-up' : 'lv-dn'}">Сигнал: ${side === 'long' ? 'LONG' : 'SHORT'}</b> · сила ${sig.score}/100`
            : '<b class="lv-mu">Сигналу немає</b>')
            + '<ul class="as-reasons">' + sig.reasons.map(x => `<li>${esc(x)}</li>`).join('') + '</ul>';
        const go = $('asGo');
        if (plan && plan.notional > 0) {
            $('asPlan').innerHTML = `<dl class="as-plan">
<div><dt>Вхід (ринок)</dt><dd>${price(plan.price)}</dd></div>
<div><dt>Стоп</dt><dd class="lv-dn">${price(plan.sl)} (${plan.slPct.toFixed(2)}%)</dd></div>
<div><dt>Тейк</dt><dd class="lv-up">${price(plan.tp)} (${(plan.slPct * settings.rr).toFixed(2)}%)</dd></div>
<div><dt>Сума / плече</dt><dd>${plan.notional} USDT · ${plan.lev}×</dd></div>
<div><dt>Ризик до стопа</dt><dd>≈ ${plan.riskUsd.toFixed(2)} USDT</dd></div></dl>`
                + plan.warnings.map(w => `<p class="lv-note lv-warn">${esc(w)}</p>`).join('');
            go.disabled = false;
            go.dataset.side = plan.side; go.dataset.notional = String(plan.notional); go.dataset.lev = String(plan.lev);
        } else {
            $('asPlan').innerHTML = plan ? plan.warnings.map(w => `<p class="lv-note lv-warn">${esc(w)}</p>`).join('') : '';
            go.disabled = true;
        }
    }

    function open(s) {
        sym = s;
        for (const k of Object.keys(A.BOUNDS)) $('as_' + k).value = settings[k];
        $('asPanel').hidden = false;
        render();
        $('asPanel').scrollIntoView({ block: 'nearest' });
    }

    function bind() {
        $('asClose').addEventListener('click', () => { $('asPanel').hidden = true; sym = null; });
        for (const k of Object.keys(A.BOUNDS)) {
            $('as_' + k).addEventListener('change', e => { settings = A.normalizeSettings({ ...settings, [k]: parseFloat(e.target.value) }); e.target.value = settings[k]; save(); render(); });
        }
        $('asGo').addEventListener('click', e => {
            const b = e.currentTarget;
            if (b.disabled || !sym || !window.openTrade) return;
            window.openTrade({ symbol: sym, side: b.dataset.side, notional: b.dataset.notional, lev: b.dataset.lev });
        });
        window.addEventListener('scope:rows', () => { if (sym && !$('asPanel').hidden) render(); });
    }

    window.openAssist = open;
    window.addEventListener('DOMContentLoaded', () => { if ($('asPanel')) bind(); });
})();
