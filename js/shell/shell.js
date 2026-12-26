// Оболонка Scope: розділи в меню як у Digash (головні в рядку, решта в «Ще»; на телефоні — нижнє меню й аркуш «Ще»), перемикання вкладок, ціна BTC у шапці й спільні дрібні помічники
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
        const navBtn = document.getElementById('nav-' + id);
        // підсвітка: верхнє меню, пункти «Ще» і нижнє меню телефона; «Ще» світиться, коли відкритий розділ з нього
        document.querySelectorAll('.sc-main > [data-tab], #navMoreMenu [data-tab], #mNav [data-tab], #moreSheet [data-tab]').forEach(b => {
            const on = b.dataset.tab === id;
            b.classList.toggle(b.closest('.sc-main > .t-btn, .sc-main > button') === b ? 'gold-btn' : 'is-on', on);
            b.setAttribute('aria-current', on ? 'page' : 'false');
        });
        const inMore = !!document.querySelector(`#navMoreMenu [data-tab="${id}"]`);
        const more = document.getElementById('navMore');
        if (more) more.classList.toggle('gold-btn', inMore);
        const mMore = document.querySelector('#mNav [data-more]');
        if (mMore) mMore.classList.toggle('is-on', !document.querySelector(`#mNav [data-tab="${id}"]`));
        closeMenus();
        if (navBtn && !inMore && navBtn.scrollIntoView) { try { navBtn.scrollIntoView({ block: 'nearest', inline: 'nearest' }); } catch (e) { /* старі браузери */ } }
        try { history.replaceState(null, '', '#' + id); } catch (e) { /* file:// у деяких браузерах — не критично */ }
        // телефон: назва відкритого розділу посередині шапки (як у Digash), без значка
        const title = document.getElementById('hdrTitle');
        if (title) {
            const src = document.querySelector(`.sc-main > [data-tab="${id}"], #navMoreMenu [data-tab="${id}"]`);
            title.textContent = (src ? src.textContent.replace(/^[^\p{L}]+/u, '').trim() : '') || 'Okavo Scope';
        }
        if (ON_OPEN[id]) call(ON_OPEN[id]);
        if (id !== 'sim') call('leaveSim');
        if (id !== 'cmp') call('leaveCompare');
    };
    // ---------- «Ще»: випадне меню на компʼютері, аркуш знизу на телефоні ----------
    function closeMenus() {
        const m = document.getElementById('navMoreMenu'), b = document.getElementById('navMore');
        if (m) m.hidden = true;
        if (b) b.setAttribute('aria-expanded', 'false');
        const sh = document.getElementById('moreSheet'), bg = document.getElementById('moreBg');
        if (sh) sh.hidden = true;
        if (bg) bg.hidden = true;
        const mm = document.querySelector('#mNav [data-more]');
        if (mm) mm.setAttribute('aria-expanded', 'false');
    }
    window.closeMenus = closeMenus;
    function openSheet() {
        const sh = document.getElementById('moreSheet'), bg = document.getElementById('moreBg');
        if (!sh) return;
        sh.hidden = false; if (bg) bg.hidden = false;
        const mm = document.querySelector('#mNav [data-more]');
        if (mm) mm.setAttribute('aria-expanded', 'true');
        if (window.renderMoreThemes) window.renderMoreThemes();
    }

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
        if (nav) nav.addEventListener('click', e => {
            if (e.target.closest('#navMore')) {
                const m = document.getElementById('navMoreMenu'), open = m.hidden;
                closeMenus(); m.hidden = !open; e.currentTarget.querySelector('#navMore').setAttribute('aria-expanded', String(open));
                return;
            }
            const b = e.target.closest('[data-tab]'); if (b) window.openTab(b.dataset.tab, b);
        });
        const mNav = document.getElementById('mNav');
        if (mNav) mNav.addEventListener('click', e => {
            if (e.target.closest('[data-more]')) { const sh = document.getElementById('moreSheet'); if (sh && sh.hidden) openSheet(); else closeMenus(); return; }
            const b = e.target.closest('[data-tab]'); if (b) { window.openTab(b.dataset.tab, b); window.scrollTo(0, 0); }
        });
        const sheet = document.getElementById('moreSheet');
        if (sheet) sheet.addEventListener('click', e => {
            if (e.target.closest('[data-close]')) { closeMenus(); return; }
            const b = e.target.closest('[data-tab]'); if (b) { window.openTab(b.dataset.tab, b); window.scrollTo(0, 0); }
        });
        // ⌕ у шапці телефона: відкрити «Скринер» і поставити курсор у пошук за тикером
        const hs = document.getElementById('hdrSearch');
        if (hs) hs.addEventListener('click', () => {
            window.openTab('charts', document.getElementById('nav-charts'));
            const inp = document.getElementById('chSearch'); if (inp) inp.focus();
        });
        const bg = document.getElementById('moreBg');
        if (bg) bg.addEventListener('click', closeMenus);
        document.addEventListener('click', e => { if (!e.target.closest('.sc-more') && !e.target.closest('#moreSheet') && !e.target.closest('#mNav')) { const m = document.getElementById('navMoreMenu'); if (m && !m.hidden) closeMenus(); } });
        document.addEventListener('keydown', e => { if (e.key === 'Escape') closeMenus(); });
        const tab = location.hash.slice(1);       // посилання на вкладку: …/#dens
        if (tab) window.openTab(tab);
        window.addEventListener('scope:rows', e => paintTop(e.detail));
        window.addEventListener('hashchange', () => { const t = location.hash.slice(1); if (t) window.openTab(t); });
    });
})();
