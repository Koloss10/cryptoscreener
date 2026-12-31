// Чисте ядро меню профілю Scope: профіль на цьому пристрої (імʼя, колір аватара, стартова вкладка).
// Без DOM і мережі; нічого не надсилає на сервер. Тести: tests/profile-core.test.js.
// Акаунт Scope окремий від Okavo Pilot (рішення власника 16.12.2026): власний проєкт Supabase, вхід і 2FA — у «Торгівлі».
(function (root) {
    'use strict';

    const COLORS = ['pink', 'cyan', 'violet', 'green', 'amber', 'slate'];
    // Вкладки, які можна зробити стартовими (ідентифікатори view-*); підпис — для списку в меню
    // З 17.12.2026 у Scope лише розділи, як у Digash; старі «Скринер»-таблиця, «Сигнали» й «Термінал» прибрані
    const START_TABS = { charts: 'Скринер', coins: 'Монети', dens: 'Плотності', alerts: 'Алерти', listings: 'Лістинги', form: 'Формації', cons: 'Конструктор', cmp: 'Арбітраж', psych: 'Психологія', sim: 'Симулятор' };
    // Теми оформлення (палітри — у theme.css, :root[data-theme=…]); tone — світла чи темна, bg — колір рядка браузера
    const THEMES = {
        dark:     { name: 'Стандартна', tone: 'dark', bg: '#0B0D12', sw: ['#17181B', '#F472B6'] },
        light:    { name: 'Світла',   tone: 'light', bg: '#F5F7FB', sw: ['#FFFFFF', '#0891B2'] },
        midnight: { name: 'Північ',   tone: 'dark',  bg: '#05070D', sw: ['#0B1020', '#6366F1'] },
        ocean:    { name: 'Океан',    tone: 'dark',  bg: '#061420', sw: ['#0B1E2E', '#38BDF8'] },
        forest:   { name: 'Ліс',      tone: 'dark',  bg: '#08120C', sw: ['#0F1D14', '#4ADE80'] },
        graphite: { name: 'Графіт',   tone: 'dark',  bg: '#121212', sw: ['#1B1B1D', '#E5E7EB'] },
        sand:     { name: 'Пісок',    tone: 'light', bg: '#F7F3EA', sw: ['#FFFDF8', '#B45309'] },
        amethyst: { name: 'Аметист',  tone: 'dark',  bg: '#100B1A', sw: ['#181127', '#C084FC'] },
        sunset:   { name: 'Захід',    tone: 'dark',  bg: '#1A0E0A', sw: ['#241510', '#FB923C'] },
        rose:     { name: 'Рожева',   tone: 'dark',  bg: '#1A0B13', sw: ['#24101B', '#F472B6'] },
        paper:    { name: 'Папір',    tone: 'light', bg: '#FAFAF7', sw: ['#FFFFFF', '#374151'] },
        matrix:   { name: 'Матриця',  tone: 'dark',  bg: '#020803', sw: ['#06120A', '#22C55E'] }
    };
    // Вигляди інтерфейсу (css/looks.css); тема «Стандартна» бере кольори вибраного вигляду
    const LOOKS = { terminal: { name: 'Термінал', tone: 'dark', bg: '#0E0F11' }, feed: { name: 'Стрічка', tone: 'light', bg: '#FAFAFA' }, grid: { name: 'Багато графіків', tone: 'dark', bg: '#101216' } };
    const DEFAULT_TAB = 'charts';   // з 16.12.2026 Scope відкривається сіткою графіків (як скрінери графіків); раніше — «Скринер»

    // v: 2 — профіль після зміни стартової вкладки за замовчуванням. У старих профілях (без v) «Скринер» стояв лише як
    // тодішнє значення за замовчуванням, тож переводимо його на «Графіки»; явний вибір після оновлення зберігається.
    function normalizeProfile(raw) {
        const o = raw && typeof raw === 'object' ? raw : {};
        const name = String(o.name || '').replace(/[\u0000-\u001f<>]/g, '').trim().slice(0, 32);
        let startTab = Object.prototype.hasOwnProperty.call(START_TABS, o.startTab) ? o.startTab : DEFAULT_TAB;
        return {
            name,
            color: COLORS.includes(o.color) ? o.color : COLORS[0],
            startTab,
            theme: Object.prototype.hasOwnProperty.call(THEMES, o.theme) ? o.theme : 'dark',
            look: Object.prototype.hasOwnProperty.call(LOOKS, o.look) ? o.look : 'terminal',
            v: 2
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
        return p.startTab === DEFAULT_TAB ? null : p.startTab;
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

    const api = { COLORS, THEMES, LOOKS, START_TABS, DEFAULT_TAB, normalizeProfile, initials, displayName, startTabFor, maskEmail, accountLine };
    if (typeof module !== 'undefined' && module.exports) module.exports = api;
    else root.ProfileCore = api;
})(typeof window !== 'undefined' ? window : globalThis);
