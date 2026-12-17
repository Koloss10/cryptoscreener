// Психологія трейдера: нагадування-правила за розкладом (до 10). Чисті функції без DOM.
// Тести: tests/psych-core.test.js. Бібліотека правил — власні формулювання Scope.
(function (root) {
    'use strict';

    const MAX = 10;
    const LIBRARY = [
        'Стоп ставлю до входу, а не після.',
        'Ризик на угоду — не більше, ніж я заздалегідь вирішив.',
        'Після двох збиткових угод поспіль — пауза 30 хвилин.',
        'Не відіграватися: наступна угода не повертає попередню.',
        'Вхід лише за моїм планом, не за страхом пропустити рух.',
        'Не пересуваю стоп далі від ціни.',
        'Прибуток фіксую за планом, а не тоді, коли стало страшно.',
        'Денний ліміт збитку досягнуто — на сьогодні все.',
        'Втомився або злий — не торгую.',
        'Немає сетапу — немає угоди. Чекати теж робота.',
        'Записую кожну угоду в журнал: вхід, причина, результат.',
        'Плече не збільшую, щоб «швидше заробити».'
    ];
    const DAYS = [1, 2, 3, 4, 5, 6, 0];     // пн…нд як у Date.getDay()

    const clampInt = (v, lo, hi, d) => { const n = Math.round(+v); return Number.isFinite(n) ? Math.min(hi, Math.max(lo, n)) : d; };
    const hm = s => { const m = /^([01]?\d|2[0-3]):([0-5]\d)$/.exec(String(s || '').trim()); return m ? +m[1] * 60 + +m[2] : null; };
    const fmtHm = m => `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;

    // Нагадування: текст, кожні N хвилин у вікні годин from–to, у вибрані дні тижня
    function normalize(raw) {
        const o = raw && typeof raw === 'object' ? raw : {};
        const text = String(o.text || '').replace(/[\u0000-\u001f]/g, ' ').trim().slice(0, 200);
        if (!text) return null;
        const from = hm(o.from), to = hm(o.to);
        const days = Array.isArray(o.days) ? DAYS.filter(d => o.days.includes(d)) : DAYS.slice();
        return {
            id: typeof o.id === 'string' && /^[a-z0-9]{1,20}$/.test(o.id) ? o.id : null,
            text, every: clampInt(o.every, 5, 720, 60),
            from: fmtHm(from === null ? 9 * 60 : from), to: fmtHm(to === null ? 22 * 60 : to),
            days: days.length ? days : DAYS.slice(), active: o.active !== false
        };
    }
    function normalizeList(list) {
        const out = [], seen = new Set();
        for (const r of Array.isArray(list) ? list : []) {
            const n = normalize(r);
            if (!n) continue;
            if (!n.id || seen.has(n.id)) n.id = 'r' + (out.length + 1) + Math.abs(hash(n.text)).toString(36).slice(0, 6);
            seen.add(n.id); out.push(n);
            if (out.length >= MAX) break;
        }
        return out;
    }
    function hash(s) { let h = 0; for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) | 0; return h; }

    // Чи в межах вікна годин (вікно через північ: from > to)
    function inWindow(r, date) {
        if (!r.days.includes(date.getDay())) return false;
        const m = date.getHours() * 60 + date.getMinutes(), f = hm(r.from), t = hm(r.to);
        return f <= t ? m >= f && m < t : m >= f || m < t;
    }

    // Які нагадування показати зараз: активні, у своєму вікні, і від останнього показу минуло every хвилин
    function due(list, lastShown, now) {
        const date = new Date(now);
        return list.filter(r => r.active && inWindow(r, date) && (!lastShown[r.id] || now - lastShown[r.id] >= r.every * 60000));
    }

    const api = { MAX, LIBRARY, DAYS, normalize, normalizeList, inWindow, due };
    if (typeof module !== 'undefined' && module.exports) module.exports = api;
    else root.PsychCore = api;
})(typeof window !== 'undefined' ? window : globalThis);
