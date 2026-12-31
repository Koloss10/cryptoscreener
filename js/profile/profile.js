// Меню профілю Scope (кнопка-аватар у шапці): імʼя й колір аватара, стартова вкладка, обране, скидання налаштувань
// на цьому пристрої, стан власного акаунта Scope (вхід, 2FA) і переходи до входу та ключів у «Торгівлі».
// Сам нічого не надсилає на сервер: стан входу читає з локальної сесії через window.scopeAuth (trade.js).
// Ядро — profile-core.js (tests/profile-core.test.js).
(function () {
    'use strict';

    const P = window.ProfileCore;
    const STORE_KEY = 'okavo_scope_profile_v1';
    // Ключі сховища Scope, які стирає «Скинути налаштування Scope» (дані Pilot не чіпаються)
    const SCOPE_KEYS = ['okavo_scope_profile_v1', 'okavo_scope_charts_v1', 'cs_live_v1'];
    const $ = id => document.getElementById(id);
    let prof = load();

    function load() {
        try { return P.normalizeProfile(JSON.parse(localStorage.getItem(STORE_KEY) || 'null')); }
        catch (e) { return P.normalizeProfile(null); }
    }
    function save() { try { localStorage.setItem(STORE_KEY, JSON.stringify(prof)); } catch (e) { /* приватний режим */ } }

    function favCount() {
        try { const s = JSON.parse(localStorage.getItem('okavo_scope_charts_v1') || 'null'); return s && Array.isArray(s.favs) ? s.favs.length : 0; }
        catch (e) { return 0; }
    }

    // Тема: атрибут data-theme на <html> перемикає палітру CSS; графіки на canvas беруть кольори з неї при наступному малюванні,
    // тому після зміни теми просимо всі вкладки перемалюватися (ті самі обробники, що й при зміні розміру вікна)
    function applyTheme(redraw) {
        const t = P.THEMES[prof.theme] || P.THEMES.dark, root = document.documentElement;
        if (prof.theme === 'dark') root.removeAttribute('data-theme'); else root.setAttribute('data-theme', prof.theme);
        const look = P.LOOKS[prof.look], own = prof.theme === 'dark';     // «Стандартна» тема — кольори вигляду
        root.dataset.look = prof.look;
        root.dataset.tone = own ? look.tone : t.tone;
        const m = document.querySelector('meta[name="theme-color"]');
        if (m) m.setAttribute('content', own ? look.bg : t.bg);
        if (redraw) { window.dispatchEvent(new CustomEvent('scope:theme', { detail: prof.theme })); window.dispatchEvent(new Event('resize')); }
    }
    applyTheme(false);
    function pickTheme(id) {
        prof = P.normalizeProfile({ ...prof, theme: id }); save();
        document.querySelectorAll('[data-theme-id]').forEach(x => x.setAttribute('aria-pressed', String(x.dataset.themeId === prof.theme)));
        applyTheme(true);
    }
    const themeButtons = () => Object.entries(P.THEMES).map(([k, t]) =>
        `<button type="button" class="pf-theme" data-theme-id="${k}" aria-pressed="${k === prof.theme}" style="--sw1:${t.sw[0]};--sw2:${t.sw[1]}"><span class="pf-theme-sw" aria-hidden="true"></span>${t.name}</button>`).join('');
    // Ті самі теми в аркуші «Ще» на телефоні (shell.js викликає перед показом аркуша)
    window.renderMoreThemes = () => { const el = $('moreThemes'); if (el) el.innerHTML = themeButtons(); };

    // Вигляд міняє розкладку карток і списків, тому після вибору сторінка перезавантажується
    function pickLook(id) {
        if (id === prof.look) return;
        prof = P.normalizeProfile({ ...prof, look: id }); save();
        location.reload();
    }
    const lookButtons = () => Object.entries(P.LOOKS).map(([k, l]) =>
        `<button type="button" class="pf-theme" data-look-id="${k}" aria-pressed="${k === prof.look}">${l.name}</button>`).join('');
    const renderThemes = window.renderMoreThemes;
    window.renderMoreThemes = () => { renderThemes(); const el = $('moreLooks'); if (el) el.innerHTML = lookButtons(); };

    function paintAvatar() {
        for (const el of [$('pfAvatar'), $('pfMenuAvatar')]) {
            el.textContent = P.initials(prof.name);
            el.dataset.color = prof.color;
        }
        $('pfMenuName').textContent = P.displayName(prof);
        $('pfBtn').setAttribute('aria-label', 'Меню профілю: ' + P.displayName(prof));
    }

    function renderMenu() {
        $('pfName').value = prof.name;
        $('pfColors').innerHTML = P.COLORS.map(c =>
            `<button type="button" class="pf-swatch" data-color="${c}" aria-pressed="${c === prof.color}" aria-label="Колір ${c}"></button>`).join('');
        $('pfStart').innerHTML = Object.entries(P.START_TABS).filter(([k]) => $('nav-' + k)).map(([k, v]) => `<option value="${k}"${k === prof.startTab ? ' selected' : ''}>${v}</option>`).join('');
        $('pfThemes').innerHTML = themeButtons();
        $('pfLooks').innerHTML = lookButtons();
        $('pfFavRow').hidden = !$('view-charts');      // обране живе у вкладці «Графіки»
        const n = favCount();
        $('pfFavs').textContent = n ? `${n} ${n % 10 === 1 && n % 100 !== 11 ? 'монета' : (n % 10 >= 2 && n % 10 <= 4 && (n % 100 < 12 || n % 100 > 14)) ? 'монети' : 'монет'}` : 'поки порожньо';
        paintAvatar();
    }

    // Стан акаунта Scope: лише з локальної сесії (window.scopeAuth з trade.js)
    async function renderAccount() {
        const el = $('pfAcct');
        let st = { signedIn: false, aal2: false, email: '' };
        try { if (window.scopeAuth) st = await window.scopeAuth.status(); } catch (e) { /* без мережі — показуємо гостя */ }
        const acc = P.accountLine(st);
        el.textContent = acc.text;
        el.dataset.s = acc.tone;
        $('pfLoginLbl').textContent = acc.action;
        $('pfSignOut').hidden = !st.signedIn;
    }

    function open() {
        renderMenu();
        renderAccount();
        $('pfMenu').hidden = false;
        $('pfBtn').setAttribute('aria-expanded', 'true');
        $('pfName').focus();
    }
    function close() {
        $('pfMenu').hidden = true;
        $('pfBtn').setAttribute('aria-expanded', 'false');
    }
    const isOpen = () => !$('pfMenu').hidden;

    function bind() {
        $('pfBtn').addEventListener('click', e => { e.stopPropagation(); isOpen() ? close() : open(); });
        $('pfClose').addEventListener('click', () => { close(); $('pfBtn').focus(); });
        document.addEventListener('keydown', e => { if (e.key === 'Escape' && isOpen()) { close(); $('pfBtn').focus(); } });
        document.addEventListener('click', e => {
            // e.target може бути вже прибраний з DOM (перемальований вміст меню) — тоді це клік усередині меню
            if (isOpen() && e.target.isConnected && !e.target.closest('#pfMenu') && !e.target.closest('#pfBtn')) close();
        });

        $('pfName').addEventListener('input', e => { prof = P.normalizeProfile({ ...prof, name: e.target.value }); save(); paintAvatar(); });
        $('pfColors').addEventListener('click', e => {
            const b = e.target.closest('[data-color]'); if (!b) return;
            prof = P.normalizeProfile({ ...prof, color: b.dataset.color }); save();
            $('pfColors').querySelectorAll('[data-color]').forEach(x => x.setAttribute('aria-pressed', String(x === b)));
            paintAvatar();
        });
        const lang = window.scopeLang ? window.scopeLang.get() : 'uk';
        $('pfLang').querySelectorAll('[data-lang]').forEach(b => { b.setAttribute('aria-pressed', String(b.dataset.lang === lang)); b.classList.toggle('ch-on', b.dataset.lang === lang); });
        $('pfLang').addEventListener('click', e => { const b = e.target.closest('[data-lang]'); if (b && window.scopeLang && b.dataset.lang !== lang) window.scopeLang.set(b.dataset.lang); });
        for (const id of ['pfLooks', 'moreLooks']) $(id).addEventListener('click', e => { const b = e.target.closest('[data-look-id]'); if (b) pickLook(b.dataset.lookId); });
        $('pfThemes').addEventListener('click', e => { const b = e.target.closest('[data-theme-id]'); if (b) pickTheme(b.dataset.themeId); });
        if ($('moreThemes')) $('moreThemes').addEventListener('click', e => { const b = e.target.closest('[data-theme-id]'); if (b) pickTheme(b.dataset.themeId); });
        $('pfStart').addEventListener('change', e => { prof = P.normalizeProfile({ ...prof, startTab: e.target.value }); save(); });
        $('pfGoFavs').addEventListener('click', () => {
            close();
            const nav = $('nav-charts');
            if (nav && window.openTab) window.openTab('charts', nav);
        });
        $('pfReset').addEventListener('click', () => {
            if (!confirm('Скинути профіль, робочі простори графіків і фільтри скринера на цьому пристрої? Дані Okavo Pilot не зміняться.')) return;
            try { SCOPE_KEYS.forEach(k => localStorage.removeItem(k)); } catch (e) { /* приватний режим */ }
            // Видалення з localStorage доходить до сховища браузера асинхронно. Якщо перезавантажити одразу, нова сторінка
            // (часто в новому процесі) інколи ще читає старий профіль. Коротка пауза дає видаленню зберегтися.
            close();
            setTimeout(() => location.reload(), 300);
        });
        $('pfMenu').addEventListener('click', e => {
            const b = e.target.closest('[data-go]'); if (!b) return;
            close();
            if (window.openTab) window.openTab(b.dataset.go);     // торгівля й бот — поза верхнім меню, лише з профілю
        });
        $('pfSignOut').addEventListener('click', async () => {
            if (!window.scopeAuth) return;
            await window.scopeAuth.signOut();
            renderAccount();
        });
    }

    function start() {
        if (!$('pfBtn')) return;
        bind();
        paintAvatar();
        const tab = P.startTabFor(prof, location.hash);
        const nav = tab && $('nav-' + tab);
        if (nav && window.openTab) window.openTab(tab, nav);
    }

    window.addEventListener('DOMContentLoaded', start);
})();
