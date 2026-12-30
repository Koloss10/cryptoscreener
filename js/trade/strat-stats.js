// Підсумки угод кожної стратегії на Bybit Demo для карток вкладки «Бот» (js/trade/bot-strat.js).
// Угоди — рядки bot_trades зі strategy (bot.js читає їх зі своєю RLS). Лише показ: нічого не торгує й не зберігає.
// Тести: tests/strat-stats.test.js.
(function (root) {
    'use strict';

    const R = () => root.BotResultsCore || (typeof require === 'function' ? require('./bot-results-core.js') : null);
    const OPEN = ['open', 'opening'];
    const num = v => (v === null || v === undefined || v === '' || !Number.isFinite(+v) ? null : +v);

    // { strategy: { n — закритих, wins — у плюс, pnl — сума результатів з біржі, USDT, open — монети відкритих угод,
    //   unknown — закритих без результату з біржі, known / fees / noFee / move — як у BotResultsCore.sum } }; угоди без стратегії й невдалі входи не рахуються
    function byStrategy(rows) {
        const out = {};
        for (const r of Array.isArray(rows) ? rows : []) {
            if (!r || !r.strategy || !(r.status === 'closed' || OPEN.includes(r.status))) continue;
            const s = out[r.strategy] || (out[r.strategy] = { n: 0, wins: 0, pnl: 0, open: [], unknown: 0, known: 0, fees: 0, noFee: 0, move: 0 });
            if (OPEN.includes(r.status)) { s.open.push(r.symbol); continue; }
            s.n++;
            const p = num(r.pnl);
            if (p === null) { s.unknown++; continue; }
            s.pnl = +(s.pnl + p).toFixed(8);
            if (p > 0) s.wins++;
            s.known++;
            const f = R().feeOf(r);
            if (f === null) s.noFee++; else { s.fees = +(s.fees + f).toFixed(8); s.move = +(s.move + p + f).toFixed(8); }
        }
        return out;
    }

    const plural = (n, one, few, many) => {
        const a = n % 10, b = n % 100;
        return a === 1 && b !== 11 ? one : a >= 2 && a <= 4 && (b < 12 || b > 14) ? few : many;
    };
    const usd = v => (v > 0 ? '+' : v < 0 ? '−' : '') + Math.abs(v).toFixed(2).replace('.', ',') + ' USDT';
    const base = s => String(s).replace(/USDT$/, '');

    // Один рядок для картки; знак +/− дублює колір
    function line(s) {
        if (!s || (!s.n && !s.open.length)) return 'Угод ще не було.';
        const parts = [`${s.n} ${plural(s.n, 'угода', 'угоди', 'угод')}`, `${s.wins} у плюс`,
            usd(s.pnl) + (s.unknown ? ` (${s.unknown} без результату з біржі)` : '')];
        if (s.open.length) parts.push(`зараз ${s.open.length === 1 ? 'відкрита' : 'відкриті'}: ${s.open.map(base).join(', ')}`);
        return parts.join(' · ');
    }
    const fees = s => R().feeText(s);      // другий рядок картки; '' — комісії невідомі
    const sign = s => (s && s.pnl > 0 ? 'up' : s && s.pnl < 0 ? 'dn' : '');

    const api = { byStrategy, line, fees, sign };
    if (typeof module !== 'undefined' && module.exports) module.exports = api;
    else root.StratStats = api;
})(typeof window !== 'undefined' ? window : globalThis);
