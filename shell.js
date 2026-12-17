// Оболонка Scope: десять розділів у меню (як у Digash), перемикання вкладок, ціна BTC у шапці й спільні дрібні помічники
// (формат ціни, звук). Торгівля й бот відкриваються з меню профілю. Замінює старі app.js і nav.js (17.12.2026).
(function () {
    'use strict';

    // ---------- спільні помічники для інших модулів ----------
    window.fmt = function (p) {
        p = parseFloat(p);
        if (isNaN(p)) return '0.00';
        if (p >= 1000) return p.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
        if (p >= 1) return p.toFixed(3);
        if (p >= 0.01) return p.toFixed(4);
        return p.toFixed(7);
    };
    window.fmtK = n => Intl.NumberFormat('en-US', { notation: 'compact', maximumFractionDigits: 2 }).format(Number(n) || 0);
    window.beep = function (freq) {
        try {
            const ctx = new (window.AudioContext || window.webkitAudioContext)();
            const o = ctx.createOscillator(), g = ctx.createGain();
            o.connect(g); g.connect(ctx.destination); o.frequency.value = freq || 680;
            g.gain.setValueAtTime(0.15, ctx.currentTime); g.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + 0.35);
            o.start(); o.stop(ctx.currentTime + 0.35);
        } catch (e) { /* без звуку — не критично */ }
    };

    // ---------- вкладки ----------
    const DEFAULT_TAB = 'charts';
    // Що оновити при відкритті вкладки (функції реєструють модулі вкладок)
    const ON_OPEN = {
        charts: 'renderCharts', coins: 'renderCoins', dens: 'renderDens', form: 'renderForm', alerts: 'renderServerAlerts',
        listings: 'renderListings', psych: 'renderPsych', cons: 'renderCons', sim: 'renderSim', cmp: 'renderCompare',
        trade: 'renderTrade', bot: 'renderBot'
    };
    const call = name => { if (typeof window[name] === 'function') window[name](); };

    window.openTab = function (id, btn) {
        if (!document.getElementById('view-' + id)) id = DEFAULT_TAB;       // старі посилання (#live, #terminal, #sig…) ведуть на «Скринер»
        document.querySelectorAll('.tab-view').forEach(v => v.classList.toggle('hidden', v.id !== 'view-' + id));
        const navBtn = btn && btn.dataset && btn.dataset.tab === id ? btn : document.getElementById('nav-' + id);
        document.querySelectorAll('.sc-main [data-tab]').forEach(b => {
            const on = b === navBtn;
            b.classList.toggle('gold-btn', on);
            b.setAttribute('aria-current', on ? 'page' : 'false');
        });
        if (navBtn && navBtn.scrollIntoView) { try { navBtn.scrollIntoView({ block: 'nearest', inline: 'nearest' }); } catch (e) { /* старі браузери */ } }
        try { history.replaceState(null, '', '#' + id); } catch (e) { /* file:// у деяких браузерах — не критично */ }
        if (ON_OPEN[id]) call(ON_OPEN[id]);
        if (id !== 'sim') call('leaveSim');
        if (id !== 'cmp') call('leaveCompare');
    };
    // Кнопка «відкрити монету» з будь-якої вкладки — великий графік у «Монетах»
    window.openFuturesChart = sym => {
        if (window.openCoin) window.openCoin(sym);
        else window.openTab('coins');
    };

    // ---------- ціна BTC у шапці (з того самого потоку, що й сітка) ----------
    function paintTop(rows) {
        const r = (rows || []).find(x => x.symbol === 'BTCUSDT');
        const price = document.getElementById('topPrice'), chg = document.getElementById('topChange');
        if (!r || !price || !chg) return;
        price.textContent = '$' + window.fmt(r.price);
        const c = typeof r.chg24 === 'number' ? r.chg24 : null;
        chg.textContent = c === null ? '' : (c >= 0 ? '+' : '') + c.toFixed(2) + '%';
        chg.className = 'text-[11px] font-bold ' + (c === null ? 'text-slate-400' : c >= 0 ? 'text-emerald-400' : 'text-red-400');
    }

    window.addEventListener('DOMContentLoaded', () => {
        const nav = document.querySelector('.sc-main');
        if (nav) nav.addEventListener('click', e => { const b = e.target.closest('[data-tab]'); if (b) window.openTab(b.dataset.tab, b); });
        const tab = location.hash.slice(1);       // посилання на вкладку: …/#dens
        if (tab) window.openTab(tab);
        window.addEventListener('scope:rows', e => paintTop(e.detail));
        window.addEventListener('hashchange', () => { const t = location.hash.slice(1); if (t) window.openTab(t); });
    });
})();
