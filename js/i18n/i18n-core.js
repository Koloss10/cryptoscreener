// Чисте ядро перекладу інтерфейсу: словник «український фрагмент → англійський» і жадібний пошук найдовшого фрагмента від кожного слова.
// Числа, назви монет і все, чого немає у словнику, лишається як є. Тести: tests/i18n-core.test.js.
(function (root) {
    'use strict';

    const CYR = /[а-яіїєґ]/i, LETTER = /[\p{L}\p{M}'ʼ’]/u, WORD = /[\p{L}\p{M}\d'ʼ’]+/uy;
    const CACHE_MAX = 5000;
    const flip = s => { const a = s[0], b = a === a.toUpperCase() ? a.toLowerCase() : a.toUpperCase(); return b + s.slice(1); };
    const norm = s => s.replace(/\s+/g, ' ');

    function create(dict) {
        const index = new Map(), cache = new Map();
        for (const k of Object.keys(dict)) {
            WORD.lastIndex = 0;
            const m = WORD.exec(k);
            if (m) index.set(m[0], [...(index.get(m[0]) || []), k]);
        }
        for (const list of index.values()) list.sort((a, b) => b.length - a.length);
        const fits = (text, k, i) => text.startsWith(k, i) && !(LETTER.test(k[k.length - 1]) && LETTER.test(text[i + k.length] || ''));
        // найдовший фрагмент, що починається тут; друга спроба — з іншим регістром першої літери
        function find(text, i, word) {
            const hit = (index.get(word) || []).find(k => fits(text, k, i));
            if (hit) return { len: hit.length, en: dict[hit] };
            const other = flip(word), rest = text.slice(i + 1);
            const alt = (index.get(other) || []).find(k => rest.startsWith(k.slice(1)) && !(LETTER.test(k[k.length - 1]) && LETTER.test(text[i + k.length] || '')));
            return alt ? { len: alt.length, en: flip(dict[alt]) } : null;
        }
        function translate(raw) {
            const src = String(raw);
            if (!CYR.test(src)) return src;
            if (cache.has(src)) return cache.get(src);
            const lead = /^\s*/.exec(src)[0], text = norm(src.slice(lead.length));
            let out = lead, i = 0;
            while (i < text.length) {
                WORD.lastIndex = i;
                const m = WORD.exec(text);
                if (!m) { out += text[i] === '«' ? '“' : text[i] === '»' ? '”' : text[i]; i++; continue; }
                const f = find(text, i, m[0]);
                if (f) { out += f.en; i += f.len; } else { out += m[0]; i += m[0].length; }
            }
            if (cache.size >= CACHE_MAX) cache.clear();
            cache.set(src, out);
            return out;
        }
        return { translate, has: t => CYR.test(t) };
    }

    const api = { create, CYR };
    if (typeof module !== 'undefined' && module.exports) module.exports = api;
    root.I18nCore = api;
})(typeof window !== 'undefined' ? window : globalThis);
