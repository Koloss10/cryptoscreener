// Звіт бектесту стратегії: результат по вікнах (дні, тижні, місяці), свіжий період окремо, таблиця монет.
// Угоди — з StratCore.run, у кожної додано sym: { sym, t, tx — хвилини Unix входу й виходу, ret — % від суми угоди після комісій }.
// Угода належить вікну, у якому закрилась. Без DOM і мережі. Тести: tests/strat-report.test.js.
(function (root) {
    'use strict';

    const core = () => root.BosCore || (typeof require === 'function' ? require('./bos-core.js') : null);
    const DAY = 1440, FRESH = 0.3, STAKE = 100, DEPOSIT = 1000;
    const MIN_ALL = 30, MIN_FRESH = 10;      // менше угод — висновку не робимо
    const UNITS = Object.freeze({ day: 1, week: 7, month: 30 });
    const PERIODS = Object.freeze([7, 30, 90]);
    const COINS_MAX = 10;
    const stats = list => core().stats(list, STAKE, DEPOSIT);

    // Повні вікна по days днів, відлічені від кінця періоду назад (останнє вікно завжди найсвіжіше); від старих до нових.
    // Неповний залишок на початку в вікна не входить: його тривалість — skipped, днів.
    function windows(trades, from, to, days) {
        const size = days * DAY, n = Math.floor((to - from) / size + 1e-9);
        const list = Array.from({ length: n }, (_, k) => {
            const a = to - (n - k) * size, b = a + size;
            return { from: a, to: b, ...stats(trades.filter(x => x.tx >= a && (x.tx < b || (b === to && x.tx <= to)))) };
        });
        const active = list.filter(w => w.n);
        return { days, list, active: active.length, plus: active.filter(w => w.pnlUsd > 0).length, empty: n - active.length, skipped: Math.round((to - from) / DAY - n * days) };
    }

    // few — замало угод; both — плюс і раніше, і тепер; faded — свіжий період у мінусі після плюса; late — плюс лише тепер; minus — мінус скрізь
    function verdict(before, fresh) {
        if (before.n + fresh.n < MIN_ALL || fresh.n < MIN_FRESH || !before.n) return 'few';
        const b = before.pnlUsd > 0, f = fresh.pnlUsd > 0;
        return b && f ? 'both' : b ? 'faded' : f ? 'late' : 'minus';
    }

    // coins: [{ sym, since — перша хвилина історії монети }]; from/to — хвилини
    function build({ trades, coins, from, to }) {
        const done = trades.filter(x => x.tx >= from && x.tx <= to);
        const split = to - Math.max(1, Math.round((to - from) / DAY * FRESH)) * DAY;
        const before = stats(done.filter(x => x.tx < split)), fresh = stats(done.filter(x => x.tx >= split));
        const table = coins.map(c => {
            const own = done.filter(x => x.sym === c.sym);
            return { sym: c.sym, short: c.since > from + DAY ? c.since : null, ...stats(own), fresh: stats(own.filter(x => x.tx >= split)).pnlUsd };
        }).sort((a, b) => !!b.n - !!a.n || b.pnlUsd - a.pnlUsd || a.sym.localeCompare(b.sym));
        const total = stats(done);
        const best = table.length > 1 && total.pnlUsd > 0 ? table[0] : null;
        return {
            from, to, split, total, before, fresh, verdict: verdict(before, fresh), coins: table,
            // увесь плюс тримається на одній монеті: без неї — мінус
            oneCoin: best && total.pnlUsd - best.pnlUsd <= 0 ? best.sym : null,
            windows: Object.fromEntries(Object.entries(UNITS).filter(([, d]) => (to - from) / DAY >= 2 * d).map(([k, d]) => [k, windows(done, from, to, d)]))
        };
    }

    // Межі сторінок свічок по size хвилин: [{ start, end }] у мс, разом покривають [from, to) без перекриття
    function pages(from, to, size) {
        const out = [];
        for (let a = from; a < to; a += size) out.push({ start: a * 60e3, end: Math.min(to, a + size) * 60e3 - 1 });
        return out;
    }

    const api = { DAY, UNITS, PERIODS, COINS_MAX, STAKE, DEPOSIT, MIN_ALL, MIN_FRESH, windows, verdict, build, pages };
    if (typeof module !== 'undefined' && module.exports) module.exports = api;
    else root.StratReport = api;
})(typeof window !== 'undefined' ? window : globalThis);
