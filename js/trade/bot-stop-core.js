// «Зупинити й чекати» / «Закрити зараз» (вкладка «Бот»): відкриті угоди бота, їхній прибуток зараз і тексти.
// Чиста логіка без DOM; вигляд — bot-stop.js. Тести: tests/bot-stop-core.test.js.
(function (root) {
    'use strict';

    const R = root.BotResultsCore || (typeof require === 'function' ? require('./bot-results-core.js') : null);
    const LONG_MIN = 3;             // довше — закриття затрималось, пояснюємо, де причина
    const EX = { bybit: 'Bybit Demo', binance: 'Binance Testnet' };
    const deals = n => `${n} ${R.plural(n, 'угода', 'угоди', 'угод')}`;

    // Відкриті угоди: strat undefined — усі, інакше лише цієї стратегії.
    // pos — позиції біржі { SYMBOL: { pnl } } або null (не прочитано): тоді прибуток невідомий, а не нуль
    function rows(trades, pos, strat) {
        return R.opened(trades).filter(t => strat === undefined || t.strategy === strat).map(t => {
            const p = pos && Object.hasOwn(pos, t.symbol) ? pos[t.symbol] : null;
            return { id: t.id, symbol: t.symbol, coin: R.base(t.symbol), side: t.side === 'long' ? 'LONG ↑' : 'SHORT ↓', name: R.nameOf(t.strategy),
                ex: t.exchange || 'bybit', pnl: p ? R.num(p.pnl) : null, closing: t.close_req || null };
        });
    }

    const sum = list => {
        const known = list.filter(x => x.pnl !== null);
        return { n: list.length, known: known.length, pnl: +known.reduce((a, x) => a + x.pnl, 0).toFixed(8) };
    };
    const money = x => (x === null ? 'прибуток невідомий' : `${R.usd(x)} USDT`);

    // «2 угоди відкрито, зараз −1,20 USDT»
    function headline(list) {
        const s = sum(list);
        if (!s.n) return 'Відкритих угод немає.';
        const part = s.known && s.known < s.n ? ` (без ${s.n - s.known}, де прибуток невідомий)` : '';
        return `Відкрито: ${deals(s.n)}, зараз ${s.known ? money(s.pnl) + part : 'прибуток невідомий'}.`;
    }

    // Що ще закривається; '' — нічого. exNow — біржа в налаштуваннях бота
    function closing(list, now, exNow) {
        const wait = list.filter(x => x.closing);
        if (!wait.length) return '';
        const names = wait.map(x => x.coin).join(', ');
        const away = wait.filter(x => x.ex !== exNow);
        if (away.length) return `Ще не закрито: ${names}. ${away.map(x => x.coin).join(', ')} — на ${EX[away[0].ex] || away[0].ex}: поверніть цю біржу в налаштуваннях бота, і він закриє.`;
        const min = Math.floor((now - Math.min(...wait.map(x => Date.parse(x.closing)))) / 60e3);
        if (min >= LONG_MIN) return `Ще не закрито: ${names} (чекає ${min} хв). Бот повторює щохвилини; причину видно в рядку «Останній запуск» нижче.`;
        return `Закривається: ${names}. Бот робить це під час найближчого запуску, приблизно за хвилину. Сторінку можна закрити.`;
    }

    const api = { rows, sum, money, headline, closing, deals };
    if (typeof module !== 'undefined' && module.exports) module.exports = api;
    else root.BotStopCore = api;
})(typeof window !== 'undefined' ? window : globalThis);
