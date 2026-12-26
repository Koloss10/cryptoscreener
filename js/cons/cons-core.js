// Конструктор екрана: розкладка з віджетів і зв'язані групи. Чисті функції без DOM.
// Тести: tests/cons-core.test.js. Розкладка — це лише налаштування, її можна експортувати й імпортувати як JSON.
(function (root) {
    'use strict';

    const WIDGETS = { chart: 'Графік', grid: 'Сітка графіків', list: 'Список монет', map: 'Карта плотностей', book: 'Стакан', signals: 'Сигнали формацій' };
    // Розкладки: кількість колонок і рядків CSS-сітки та розмір кожного слота (колонок × рядків)
    const PRESETS = {
        two: { name: '2 поруч', cols: 2, rows: 1, slots: [[1, 1], [1, 1]] },
        main3: { name: 'Великий + 2', cols: 3, rows: 2, slots: [[2, 2], [1, 1], [1, 1]] },
        four: { name: '2 × 2', cols: 2, rows: 2, slots: [[1, 1], [1, 1], [1, 1], [1, 1]] },
        six: { name: '3 × 2', cols: 3, rows: 2, slots: [[1, 1], [1, 1], [1, 1], [1, 1], [1, 1], [1, 1]] }
    };
    const DEFAULT_WIDGETS = ['chart', 'list', 'book', 'map', 'signals', 'grid'];
    const GROUPS = ['a', 'b', ''];          // дві групи зв'язку й «без групи»
    const TFS = ['1m', '3m', '5m', '15m', '30m', '1h', '2h', '4h', '6h', '12h', '1d', '1w', '1M'];
    const SYM = /^[A-Z0-9]{1,20}USDT$/;

    function normalizeSlot(raw, i) {
        const o = raw && typeof raw === 'object' ? raw : {};
        return {
            w: WIDGETS[o.w] ? o.w : DEFAULT_WIDGETS[i % DEFAULT_WIDGETS.length],
            sym: typeof o.sym === 'string' && SYM.test(o.sym) ? o.sym : 'BTCUSDT',
            tf: TFS.includes(o.tf) ? o.tf : '5m',
            group: GROUPS.includes(o.group) ? o.group : 'a'
        };
    }
    function normalize(raw) {
        const o = raw && typeof raw === 'object' ? raw : {};
        const preset = PRESETS[o.preset] ? o.preset : 'main3';
        const slots = Array.from({ length: PRESETS[preset].slots.length }, (_, i) => normalizeSlot(Array.isArray(o.slots) ? o.slots[i] : null, i));
        return { v: 1, preset, slots };
    }
    // Інша розкладка зберігає вміст перших слотів
    const setPreset = (layout, preset) => normalize({ ...layout, preset });

    // Вибір монети у віджеті: міняє монету в усіх слотах тієї самої групи (без групи — лише в цьому слоті)
    function pick(layout, index, sym) {
        if (!SYM.test(sym) || !layout.slots[index]) return layout;
        const g = layout.slots[index].group;
        return { ...layout, slots: layout.slots.map((s, i) => (i === index || (g && s.group === g) ? { ...s, sym } : s)) };
    }
    const setSlot = (layout, index, patch) => normalize({ ...layout, slots: layout.slots.map((s, i) => (i === index ? { ...s, ...patch } : s)) });

    // Експорт — стабільний JSON; імпорт — лише з JSON розкладки Scope, решта ігнорується
    const exportJson = layout => JSON.stringify(normalize(layout));
    function importJson(text) {
        let o;
        try { o = JSON.parse(String(text || '')); } catch (e) { return null; }
        if (!o || typeof o !== 'object' || o.v !== 1 || !Array.isArray(o.slots)) return null;
        return normalize(o);
    }

    const api = { WIDGETS, PRESETS, GROUPS, TFS, normalize, setPreset, pick, setSlot, exportJson, importJson };
    if (typeof module !== 'undefined' && module.exports) module.exports = api;
    else root.ConsCore = api;
})(typeof window !== 'undefined' ? window : globalThis);
