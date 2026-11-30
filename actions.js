// Безпечні «inline-обробники»: атрибути data-onclick / data-onchange з простими викликами window.fn(...) виконуються без eval і inline-скриптів,
// тому CSP не потребує 'unsafe-inline' для скриптів. Дозволено лише: window.ІМʼЯ(арг, …); послідовність через «;».
// Аргумент: 'рядок' | число | [масив із аргументів] | this | this.value | document.getElementById('id').  Усе інше відхиляється.
// parseHandler — чиста функція (tests/actions.test.js).
(function (root) {
    'use strict';

    const MAX_LEN = 400;
    // Лише ці дії можна викликати з розмітки: інакше впроваджений HTML міг би викликати будь-яку window-функцію (open, fetch…).
    // Новий обробник у розмітці = нове імʼя тут (tests/actions.test.js звіряє список із index.html і nav.js).
    const ALLOWED = ['applyBtPreset', 'applyVelesTemplate', 'beep', 'botManualAverage', 'botPanicSell', 'buildMulti', 'changeSymbol', 'changeTF', 'downloadAppFile', 'executeBacktest', 'openTab', 'resetChartZoom', 'scanTop20', 'selectExchange', 'sendTgTest', 'setScrFilter', 'switchChartEngine', 'toggleBotActiveState', 'toggleBtMod', 'toggleFS', 'toggleLayer', 'updateBotGridPreview', 'zoomChart'];

    function tokenize(src) {
        const out = [];
        const re = /\s*(?:('(?:[^'\\]*)'|"(?:[^"\\]*)")|(-?\d+(?:\.\d+)?)|([A-Za-z_$][\w$]*)|([()[\],;.]))/y;
        let pos = 0;
        while (pos < src.length) {
            re.lastIndex = pos;
            const m = re.exec(src);
            if (!m) { if (/^\s*$/.test(src.slice(pos))) break; throw new Error('неприпустимий символ: ' + src.slice(pos, pos + 12)); }
            pos = re.lastIndex;
            if (m[1] !== undefined) out.push({ t: 'str', v: m[1].slice(1, -1) });
            else if (m[2] !== undefined) out.push({ t: 'num', v: Number(m[2]) });
            else if (m[3] !== undefined) out.push({ t: 'id', v: m[3] });
            else out.push({ t: 'p', v: m[4] });
        }
        return out;
    }

    function parseHandler(src) {
        if (typeof src !== 'string' || !src.trim() || src.length > MAX_LEN) throw new Error('порожній або задовгий обробник');
        const tk = tokenize(src);
        let i = 0;
        const peek = () => tk[i], next = () => tk[i++];
        const eat = (t, v) => { const x = next(); if (!x || x.t !== t || (v !== undefined && x.v !== v)) throw new Error(`очікувалось ${v || t}`); return x; };

        function arg() {
            const x = next();
            if (!x) throw new Error('несподіваний кінець');
            if (x.t === 'str' || x.t === 'num') return { k: 'lit', v: x.v };
            if (x.t === 'p' && x.v === '[') {
                const items = [];
                if (peek() && peek().t === 'p' && peek().v === ']') { next(); return { k: 'arr', v: items }; }
                for (;;) {
                    items.push(arg());
                    const sep = next();
                    if (sep && sep.t === 'p' && sep.v === ']') return { k: 'arr', v: items };
                    if (!sep || sep.t !== 'p' || sep.v !== ',') throw new Error('очікувалось , або ]');
                }
            }
            if (x.t === 'id' && x.v === 'this') {
                if (peek() && peek().t === 'p' && peek().v === '.') { next(); eat('id', 'value'); return { k: 'thisValue' }; }
                return { k: 'this' };
            }
            if (x.t === 'id' && x.v === 'document') {
                eat('p', '.'); eat('id', 'getElementById'); eat('p', '('); const id = eat('str').v; eat('p', ')');
                return { k: 'byId', v: id };
            }
            throw new Error('недозволений аргумент: ' + x.v);
        }

        const calls = [];
        while (i < tk.length) {
            eat('id', 'window'); eat('p', '.');
            const name = eat('id').v;
            eat('p', '(');
            const args = [];
            if (peek() && peek().t === 'p' && peek().v === ')') next();
            else for (;;) {
                args.push(arg());
                const sep = next();
                if (sep && sep.t === 'p' && sep.v === ')') break;
                if (!sep || sep.t !== 'p' || sep.v !== ',') throw new Error('очікувалось , або )');
            }
            calls.push({ fn: name, args });
            if (peek()) { eat('p', ';'); }
        }
        if (!calls.length) throw new Error('порожній обробник');
        return calls;
    }

    const api = { ALLOWED, parseHandler };
    if (typeof module !== 'undefined' && module.exports) { module.exports = api; return; }
    root.Actions = api;

    // ---------- прив'язка до сторінки ----------
    const cache = new Map();
    const resolve = (a, el, doc) => (a.k === 'lit' ? a.v : a.k === 'arr' ? a.v.map(x => resolve(x, el, doc))
        : a.k === 'this' ? el : a.k === 'thisValue' ? el.value : doc.getElementById(a.v));

    function run(el, attr) {
        const src = el.getAttribute(attr);
        try {
            let calls = cache.get(src);
            if (!calls) { calls = parseHandler(src); cache.set(src, calls); }
            for (const c of calls) {
                const fn = ALLOWED.includes(c.fn) ? root[c.fn] : null;
                if (typeof fn !== 'function') throw new Error('недозволена або невідома дія: ' + c.fn);
                fn.apply(root, c.args.map(a => resolve(a, el, document)));
            }
        } catch (e) { console.error('Обробник не виконано:', e.message); }
    }

    document.addEventListener('click', e => { const el = e.target.closest('[data-onclick]'); if (el) run(el, 'data-onclick'); });
    document.addEventListener('change', e => { const el = e.target.closest('[data-onchange]'); if (el) run(el, 'data-onchange'); });
})(typeof window !== 'undefined' ? window : globalThis);
