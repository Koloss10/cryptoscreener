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
            const nav = $('nav-' + b.dataset.go);
            if (nav && window.openTab) window.openTab(b.dataset.go, nav);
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
