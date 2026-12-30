// «Сторожить / Сетапи / Пропуски» (вкладка «Бот»): тексти й підсумки за даними сервера (supabase/functions/bot/watch.mjs).
// Чиста логіка без DOM; вигляд — bot-watch.js. Тести: tests/bot-watch-core.test.js.
(function (root) {
    'use strict';

    const R = root.BotResultsCore || (typeof require === 'function' ? require('./bot-results-core.js') : null);
    const STALE_MIN = 5;            // знімок старший — бот зараз не працює
    const REASONS = Object.freeze({
        slots: 'не було вільного місця', one: 'щойно відкрито іншу угоду', busy: 'на монеті вже була угода', pause: 'пауза після угоди', loss: 'денний ліміт збитку',
        guard: 'монету заблокував запобіжник', filter: 'не пройшов ваш фільтр', price: 'ціна втекла', small: 'замала сума', margin: 'не вистачило маржі',
        tick: 'немає правил ціни біржі', exchange: 'біржа відхилила вхід', unknown: 'біржа не відповіла', off: 'бота або стратегію зупинено',
        fee: 'тейк замалий для комісій', losing: 'стратегія на паузі через збитки',
        other: 'монету тримав інший бот', account: 'спільний ліміт усіх ботів',
    });
    // Що можна зробити з найчастішою причиною
    const HINTS = Object.freeze({
        slots: 'Місць стільки, скільки задано в «Угод одночасно» в налаштуваннях бота.', busy: 'Бот тримає на одній монеті лише одну угоду.',
        pause: 'Паузу задає профіль стратегії, її можна змінити в конструкторі.', loss: 'Ліміт задано в налаштуваннях бота, він обнуляється о 00:00 UTC.',
        filter: 'Фільтри — у «Де шукати» на картці стратегії.', price: 'Бот дивиться ринок раз на хвилину, за цей час ціна встигла піти.',
        small: 'Сума залежить від депозиту, ризику й відстані до стопа.', margin: 'Стелю маржі задано в запобіжниках бота.', guard: 'Правила — у запобіжниках бота.',
        fee: 'Межу задано в запобіжниках: «Тейк не менше, комісій».', losing: 'Стратегію зупинила автопауза. Відновити її можна на її картці.',
        other: 'Рахунок один на всіх ботів, тому монету тримає лише один. Дайте ботам різні монети.', account: 'Спільні ліміти задано вгорі, у «Усі боти разом».',
    });
    const BLOCK = { losing: 'на паузі через збитки', other: 'монету тримає інший бот', busy: 'на монеті вже є угода', guard: 'монету заблокував запобіжник', pause: 'пауза після угоди' };
    const nf = v => String(v).replace('.', ',');
    const reasonOf = code => REASONS[code] || 'інша причина';

    // Рядок «Сторожить»: { title, text, near } — near 0…1: наскільки близько до умови входу (null — не вимірюється)
    function item(x) {
        const side = x.dir > 0 ? 'Long' : x.dir < 0 ? 'Short' : '', to = side ? `, вхід у ${side}` : '';
        const at = (what, max) => ({ text: `${what} ${R.price(x.p)}: до ${x.k === 'line' || x.k === 'wall' ? 'неї' : 'нього'} ${nf(x.d)} %${to}`, near: Math.max(0, 1 - x.d / max) });
        const pct = (now, need) => (need > 0 ? Math.max(0, Math.min(1, now / need)) : null);
        const T = {
            level: () => at('Рівень', 3), line: () => at('Похила лінія', 3), wall: () => at('Велика заявка', 3),
            nolevel: () => ({ text: 'Немає рівня, що підходить', near: null }), noline: () => ({ text: 'Немає похилої лінії', near: null }), nowall: () => ({ text: 'Немає великої заявки поруч', near: null }),
            calm: () => ({ text: `Монета надто спокійна: NATR ${nf(x.now)} %, потрібно від ${nf(x.need)} %`, near: null }),
            short: () => ({ text: 'Ще немає доби свічок', near: null }),
            rise: () => ({ text: `Рух за добу ${nf(x.now)} %, потрібно від ${nf(x.need)} %`, near: pct(x.now, x.need) }),
            move: () => ({ text: `Рух за ${x.win} хв — ${nf(x.now)} NATR, потрібно від ${nf(x.need)}`, near: pct(x.now, x.need) }),
            text: () => ({ text: x.t || '', near: null }),
        };
        const o = Object.hasOwn(T, x.k) ? T[x.k]() : { text: 'Шукає вхід', near: null };
        return { id: x.id, title: x.sym ? R.base(x.sym) : '', name: R.nameOf(x.id), ...o, block: BLOCK[x.b] || '' };
    }
    // Рядки знімка: ближчі до входу — вище
    const items = w => (w && Array.isArray(w.items) ? w.items : []).filter(x => x && x.id).map(item).sort((a, b) => (b.near === null ? -1 : b.near) - (a.near === null ? -1 : a.near));

    // Чому бот зараз не входить (рядок угорі) або порожньо
    function why(w, enabled, now) {
        if (!enabled) return 'Бот вимкнено: нічого не сторожить.';
        if (!w || !w.at) return 'Бот ще не записав, чого чекає. Дані зʼявляться за хвилину.';
        const min = Math.floor((now - Date.parse(w.at)) / 60e3);
        if (min >= STALE_MIN) return `Останній запис бота був ${min} хв тому: зараз він не оновлює ці дані.`;
        return w.why ? `Нових входів зараз немає. ${w.why.text || ''}`.trim() : '';
    }

    // Пропуски: разом і за причинами, найчастіша — перша
    function skips(rows) {
        const list = (rows || []).filter(x => x.outcome === 'skipped'), by = new Map();
        for (const x of list) by.set(x.reason, (by.get(x.reason) || 0) + 1);
        const groups = [...by].map(([code, n]) => ({ code, n, text: reasonOf(code) })).sort((a, b) => b.n - a.n);
        return { list, groups, hint: groups.length ? HINTS[groups[0].code] || '' : '' };
    }

    const api = { REASONS, STALE_MIN, reasonOf, item, items, why, skips };
    if (typeof module !== 'undefined' && module.exports) module.exports = api;
    else root.BotWatchCore = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
