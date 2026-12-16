// Чисте ядро меню профілю Scope: профіль на цьому пристрої (імʼя, колір аватара, стартова вкладка).
// Без DOM і мережі; нічого не надсилає на сервер. Тести: tests/profile-core.test.js.
// Акаунт Scope окремий від Okavo Pilot (рішення власника 16.12.2026): власний проєкт Supabase, вхід і 2FA — у «Торгівлі».
(function (root) {
    'use strict';

    const COLORS = ['pink', 'cyan', 'violet', 'green', 'amber', 'slate'];
    // Вкладки, які можна зробити стартовими (ідентифікатори view-*); підпис — для списку в меню
    const START_TABS = { live: 'Скринер', charts: 'Графіки', dens: 'Плотності', form: 'Формації', sig: 'Сигнали', cmp: 'Порівняння', terminal: 'Термінал' };

    function normalizeProfile(raw) {
        const o = raw && typeof raw === 'object' ? raw : {};
        const name = String(o.name || '').replace(/[\u0000-\u001f<>]/g, '').trim().slice(0, 32);
        return {
            name,
            color: COLORS.includes(o.color) ? o.color : COLORS[0],
            startTab: Object.prototype.hasOwnProperty.call(START_TABS, o.startTab) ? o.startTab : 'live'
        };
    }

    // Ініціали для аватара: перші літери двох перших слів, інакше «?»
    function initials(name) {
        const words = String(name || '').trim().split(/\s+/).filter(Boolean);
        if (!words.length) return '?';
        const first = [...words[0]][0] || '';
        const second = words[1] ? [...words[1]][0] || '' : '';
        return (first + second).toUpperCase();
    }

    function displayName(p) { return p.name || 'Гість'; }

    // Вкладка, яку відкрити при завантаженні: посилання з #вкладкою має перевагу над налаштуванням
    function startTabFor(p, hash) {
        const h = String(hash || '').replace(/^#/, '');
        if (h) return null;
        return p.startTab === 'live' ? null : p.startTab;
    }

    // Рядок стану акаунта для меню: пошта показується частково (a…@gmail.com), щоб не світити її на екрані повністю
    function maskEmail(email) {
        const m = String(email || '').match(/^([^@\s]+)@([^@\s]+)$/);
        if (!m) return '';
        return m[1].slice(0, 1) + '…@' + m[2];
    }
    function accountLine(st) {
        const s = st || {};
        if (!s.signedIn) return { text: 'Гість: вхід не виконано.', tone: 'guest', action: '🔐 Увійти або зареєструватися' };
        const who = maskEmail(s.email) || 'акаунт Scope';
        return s.aal2
            ? { text: `Увійшли: ${who} · 2FA ✓`, tone: 'ok', action: '🔐 Безпека і 2FA' }
            : { text: `Увійшли: ${who} · потрібна 2FA`, tone: 'warn', action: '🔐 Підтвердити 2FA' };
    }

    const api = { COLORS, START_TABS, normalizeProfile, initials, displayName, startTabFor, maskEmail, accountLine };
    if (typeof module !== 'undefined' && module.exports) module.exports = api;
    else root.ProfileCore = api;
})(typeof window !== 'undefined' ? window : globalThis);
