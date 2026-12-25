// Чорний список монет Scope: ці монети не показуються в «Скринері» й «Плотностях» (і в картах плотностей «Конструктора»).
// Один список на браузер. Стратегії бота мають свій окремий список («Де шукати»), цей на них не впливає.
// Чиста частина (parse, format) — без DOM. Тести: tests/blacklist.test.js.
(function (root) {
    'use strict';

    const STORE_KEY = 'okavo_scope_blacklist_v1';
    const MAX = 100;
    const SYM_RE = /^[A-Z0-9]{2,20}USDT$/;

    // «pepe, DOGEUSDT; 1000shib» → ['PEPEUSDT', 'DOGEUSDT', '1000SHIBUSDT']; зайве відкидається, повтори прибираються
    function parse(text) {
        const list = String(text === null || text === undefined ? '' : text).toUpperCase().split(/[\s,;]+/)
            .map(x => x.replace(/[/.-]/g, '')).filter(Boolean).map(x => (/.USDT$/.test(x) ? x : x + 'USDT'));
        return [...new Set(list.filter(x => SYM_RE.test(x)))].slice(0, MAX);
    }
    const format = list => list.map(s => s.replace(/USDT$/, '')).join(', ');

    function createStore(storage, onChange) {
        let set = new Set();
        try {
            const saved = JSON.parse(storage.getItem(STORE_KEY) || 'null');
            if (Array.isArray(saved)) set = new Set(parse(saved.join(',')));
        } catch (e) { /* пошкоджене сховище — порожній список */ }
        return {
            has: sym => set.has(sym),
            list: () => [...set],
            text: () => format([...set]),
            setText(text) {
                set = new Set(parse(text));
                try { storage.setItem(STORE_KEY, JSON.stringify([...set])); } catch (e) { /* приватний режим — лише до перезавантаження */ }
                if (onChange) onChange();
            }
        };
    }

    const api = { STORE_KEY, MAX, parse, format, createStore };
    if (typeof module !== 'undefined' && module.exports) { module.exports = api; return; }

    root.Blacklist = api;
    let storage = { getItem: () => null, setItem: () => {} };
    try { storage = root.localStorage || storage; } catch (e) { /* сховище заборонене браузером */ }
    root.scopeBlacklist = createStore(storage, () => root.dispatchEvent(new CustomEvent('scope:blacklist')));

    // Поля «Чорний список» у різних вкладках ([data-blacklist]) показують один список; застосовується після завершення вводу
    root.addEventListener('DOMContentLoaded', () => {
        const inputs = [...document.querySelectorAll('input[data-blacklist]')];
        const sync = () => inputs.forEach(i => { i.value = root.scopeBlacklist.text(); });
        inputs.forEach(i => i.addEventListener('change', () => root.scopeBlacklist.setText(i.value)));
        root.addEventListener('scope:blacklist', sync);
        sync();
    });
})(typeof window !== 'undefined' ? window : globalThis);
