// Результати бота (вкладка «Бот»): підсумок, календар, розбивка за монетами, стратегіями й годинами, причини входу й виходу.
// Чиста логіка без DOM; вигляд — bot-results.js. Дні й години — за часом пристрою. Тести: tests/bot-results-core.test.js.
(function (root) {
    'use strict';

    const NAMES = { denBounce: 'Відскок від плотності', denBreak: 'Пробій плотності', lvlBounce: 'Відскок від рівня', lvlBreak: 'Пробій рівня',
        trBounce: 'Відскок від похилої', trBreak: 'Пробій похилої', impFade: 'Затухання імпульсу', impCont: 'Продовження імпульсу',
        dca: 'Усереднення (DCA)', bos: 'Злам структури' };
    const HELPER = 'Торговий помічник';
    // Коди bot_trades.reason (bos-live.mjs REASON_UA, bos-runner.mjs, dca-live.mjs, runner.mjs)
    const EXITS = { stop: 'спрацював стоп', sl: 'спрацював стоп', be: 'стоп у беззбитку', trail: 'трейлінг: ціна відкотилась від найкращої', step: 'стоп, підтягнутий за тейками',
        box: 'стоп за межею боковика', takes: 'виконано всі тейки', tp: 'виконано тейк', fake: 'аварійний вихід: рух не підтвердився', timer: 'минув час, відведений на угоду',
        time: 'минув час, відведений на угоду', hold: 'угода тривала надто довго', obstacle: 'ціна вперлась у перешкоду', wall: 'зникла заявка, від якої входили',
        sl_fail: 'не вдалося поставити стоп, позицію закрито', manual: 'закрито вами', external: 'закрито на біржі: стоп, тейк або вручну' };
    const NEAR = 0.25;      // вихід «біля» стопа чи тейка: не далі чверті відстані між ними
    const num = v => (v === null || v === undefined || v === '' || !Number.isFinite(+v) ? null : +v);
    const pad = n => String(n).padStart(2, '0');
    const dayKey = v => { const d = new Date(v); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`; };
    const nameOf = id => (id ? NAMES[id] || String(id) : HELPER);
    const base = s => String(s).replace(/USDT$/, '');
    const price = v => { const n = num(v); return n === null ? '' : String(+n.toPrecision(6)).replace('.', ','); };
    const usd = (v, digits = 2) => {
        const s = Math.abs(v).toFixed(digits), zero = +s === 0;
        return (zero ? '' : v > 0 ? '+' : '−') + s.replace('.', ',');
    };
    const plural = (n, one, few, many) => {
        const a = n % 10, b = n % 100;
        return a === 1 && b !== 11 ? one : a >= 2 && a <= 4 && (b < 12 || b > 14) ? few : many;
    };

    const closed = rows => (Array.isArray(rows) ? rows : []).filter(r => r && r.status === 'closed' && r.closed_at);
    const opened = rows => (Array.isArray(rows) ? rows : []).filter(r => r && (r.status === 'open' || r.status === 'opening'));

    // Угоди, закриті за останні days днів разом із сьогодні; 0 — весь час
    function period(rows, days, now) {
        if (!days) return closed(rows);
        const d = new Date(now), from = new Date(d.getFullYear(), d.getMonth(), d.getDate() - days + 1).getTime();
        return closed(rows).filter(r => Date.parse(r.closed_at) >= from);
    }
    const onDay = (rows, key) => closed(rows).filter(r => dayKey(r.closed_at) === key);

    // Комісії угоди, USDT: записані з біржі (fee), а для давніших угод стратегій — різниця між рухом ціни й результатом.
    // null — невідомо: результат помічника комісій не містить, а в усереднення й часткових виходів кількість міняється.
    const FEE_MAX = 0.01;   // різниця понад 1 % суми — це вже не комісія
    function feeOf(t) {
        const fee = num(t.fee);
        if (fee !== null) return fee;
        const [p, q, a, x] = [t.pnl, t.qty, t.entry, t.exit].map(num);
        if (!t.strategy || t.strategy === 'dca' || p === null || !(q > 0 && a > 0 && x > 0)) return null;
        const f = q * (x - a) * (t.side === 'short' ? -1 : 1) - p;
        return f >= 0 && f <= q * a * FEE_MAX ? +f.toFixed(8) : null;
    }

    // Угода без результату з біржі — не нуль: у суму й частку в плюс не входить, рахується окремо (unknown)
    function sum(rows) {
        const o = { n: rows.length, known: 0, unknown: 0, wins: 0, pnl: 0, fees: 0, noFee: 0, move: 0 };      // move — рух ціни без комісій (лише угоди з відомою комісією)
        for (const r of rows) {
            const p = num(r.pnl);
            if (p === null) { o.unknown++; continue; }
            o.known++; o.pnl += p;
            if (p > 0) o.wins++;
            const f = feeOf(r);
            if (f === null) o.noFee++; else { o.fees += f; o.move += p + f; }
        }
        for (const k of ['pnl', 'fees', 'move']) o[k] = +o[k].toFixed(8);
        return o;
    }

    const hourOf = r => new Date(r.opened_at || r.created_at || r.closed_at).getHours();
    const BY = {
        coin: { key: r => base(r.symbol), label: k => k },
        strat: { key: r => r.strategy || '', label: nameOf },
        hour: { key: hourOf, label: k => `${pad(k)}:00–${pad((k + 1) % 24)}:00` },
    };
    // Групи: монети й стратегії — від найприбутковішої, години — по порядку; лише без результату — наприкінці
    function group(rows, by) {
        const g = BY[by], m = new Map();
        for (const r of rows) { const k = g.key(r); if (!m.has(k)) m.set(k, []); m.get(k).push(r); }
        const out = [...m].map(([key, list]) => ({ key, label: g.label(key), ...sum(list) }));
        return out.sort((a, b) => (by === 'hour' ? a.key - b.key : !!b.known - !!a.known || b.pnl - a.pnl || String(a.key).localeCompare(String(b.key))));
    }

    // Місяць тижнями з понеділка: null — порожня клітинка; m — 0…11
    function calendar(rows, y, m) {
        const by = new Map();
        for (const r of closed(rows)) { const k = dayKey(r.closed_at); if (!by.has(k)) by.set(k, []); by.get(k).push(r); }
        const first = (new Date(y, m, 1).getDay() + 6) % 7, days = new Date(y, m + 1, 0).getDate();
        const cells = [...Array(first).fill(null), ...Array.from({ length: days }, (_, i) => {
            const key = `${y}-${pad(m + 1)}-${pad(i + 1)}`;
            return { key, day: i + 1, ...sum(by.get(key) || []) };
        })];
        while (cells.length % 7) cells.push(null);
        const month = cells.filter(Boolean), list = month.flatMap(c => by.get(c.key) || []);
        return { cells, total: sum(list), max: Math.max(0, ...month.map(c => Math.abs(c.pnl))) };
    }

    // «Рух ціни −1,50 · комісії −0,80 USDT» за сумою sum(); '' — комісій не знаємо в жодній угоді
    function feeText(s) {
        if (!s || s.known <= s.noFee) return '';
        const part = s.noFee ? ` (без ${s.noFee} ${plural(s.noFee, 'угоди', 'угод', 'угод')}, де комісія невідома)` : '';
        return `Рух ціни ${usd(s.move)} · комісії ${usd(-s.fees)} USDT${part}`;
    }

    const kUsd = v => (v >= 1000 ? `${Math.round(v / 1000)} тис. $` : `${Math.round(v)} $`);
    function entryText(t) {
        const at = num(t.level) !== null ? ' ' + price(t.level) : '', long = t.side === 'long';
        const w = t.wall;
        switch (t.strategy) {
            case 'denBounce': return w && num(w.price) !== null
                ? `велика заявка на ${w.side === 'bid' ? 'купівлю' : 'продаж'} ${price(w.price)}${num(w.qty) ? ` (≈ ${kUsd(w.qty * w.price)})` : ''}, вхід від неї`
                : 'вхід від великої заявки' + at;
            case 'denBreak': return `велику заявку на ${long ? 'продаж' : 'купівлю'}${at} ${num(t.eaten) ? `виконано на ${t.eaten}%` : 'виконано'}, вхід у бік пробою`;
            case 'lvlBounce': return `відскок від рівня${at}`;
            case 'lvlBreak': return `пробій рівня${at}`;
            case 'trBounce': return `відскок від похилої лінії${at && ' біля' + at}`;
            case 'trBreak': return `пробій похилої лінії${at && ' біля' + at}`;
            case 'impFade': return `різкий рух затих${at && ' біля' + at}, вхід проти нього`;
            case 'impCont': return 'сильний рух за добу прискорився на обсязі, вхід за ним';
            case 'dca': return 'без сигналу: усереднення почало нову угоду';
            case 'bos': return `злам структури${at && ' біля' + at}`;
            default: return t.strategy ? nameOf(t.strategy) : 'сигнал помічника: рух за 15 хв і сплеск обсягу';
        }
    }

    // «exchange» — позицію закрила біржа; що саме спрацювало, видно з ціни виходу
    function exitText(t) {
        if (t.status !== 'closed') return '';
        if (t.reason !== 'exchange') return EXITS[t.reason] || String(t.reason || 'причину не записано');
        const x = num(t.exit), tp = num(t.target) ?? num(t.tp), sl = num(t.sl_now) ?? num(t.sl);
        if (x !== null && tp !== null && sl !== null && tp !== sl) {
            const span = Math.abs(tp - sl) * NEAR;
            if (Math.abs(x - tp) <= span) return 'виконано тейк на біржі';
            if (Math.abs(x - sl) <= span) return 'спрацював стоп на біржі';
        }
        return EXITS.external;
    }

    function lasted(t) {
        const a = Date.parse(t.opened_at || t.created_at), b = Date.parse(t.closed_at);
        if (!(b >= a)) return '';
        const m = Math.max(1, Math.round((b - a) / 60e3));
        return m < 60 ? `${m} хв` : `${Math.floor(m / 60)} год${m % 60 ? ` ${m % 60} хв` : ''}`;
    }

    const api = { NAMES, nameOf, base, price, usd, plural, dayKey, closed, opened, period, onDay, sum, feeOf, feeText, group, calendar, entryText, exitText, lasted, num };
    if (typeof module !== 'undefined' && module.exports) module.exports = api;
    else root.BotResultsCore = api;
})(typeof window !== 'undefined' ? window : globalThis);
