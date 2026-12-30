// Кілька ботів (вкладка «Бот»): підсумок кожного, спільний рядок «Усі боти разом», назви копій.
// Чиста логіка без DOM; вигляд — bot-list.js. Правила ті самі, що на сервері (supabase/functions/bot/account.mjs). Тести: tests/bot-list-core.test.js.
(function (root) {
    'use strict';

    const MAX = 3, DEF = { max_open: 3, loss_pct: 3 }, LIMITS = { max_open: [1, 10], loss_pct: [0.5, 10] };
    const num = v => (v === null || v === undefined || v === '' || !Number.isFinite(+v) ? null : +v);
    const live = t => t.status === 'open' || t.status === 'opening';

    const stateOf = b => (b.paused_at ? 'пауза' : b.enabled ? 'працює' : 'зупинено');

    // Угоди за період → { [bot_id]: { open, n, pnl, unknown } }; угоди без результату в суму не входять
    function byBot(trades) {
        const out = {};
        for (const t of trades || []) {
            const s = out[t.bot_id] || (out[t.bot_id] = { open: 0, n: 0, pnl: 0, unknown: 0 });
            if (live(t)) { s.open++; continue; }
            if (t.status !== 'closed') continue;
            s.n++;
            const p = num(t.pnl);
            if (p === null) s.unknown++; else s.pnl = +(s.pnl + p).toFixed(8);
        }
        return out;
    }

    // Рахунок загалом. limit — збиток за добу (UTC), після якого нових угод немає в жодного бота; null — усі боти зупинені
    function total(bots, trades, acc, now) {
        const a = { ...DEF, ...(acc || {}) }, d = new Date(now); d.setUTCHours(0, 0, 0, 0);
        const today = (trades || []).filter(t => t.status === 'closed' && Date.parse(t.closed_at) >= d.getTime()).reduce((s, t) => s + (num(t.pnl) || 0), 0);
        const deps = (bots || []).filter(b => b.enabled).map(b => num(b.settings && b.settings.deposit)).filter(x => x > 0);
        const limit = deps.length ? +(Math.min(...deps) * a.loss_pct / 100).toFixed(2) : null, open = (trades || []).filter(live).length;
        return { open, room: +a.max_open, pct: +a.loss_pct, today: +today.toFixed(8), limit, full: open >= a.max_open, stopped: limit !== null && -today >= limit };
    }

    // Вільна назва для копії: «Бот 2», «Бот 3»…
    function nextName(bots) {
        const used = new Set((bots || []).map(b => b.name));
        let n = 2;
        while (used.has('Бот ' + n)) n++;
        return 'Бот ' + n;
    }

    // Чому бота не можна прибрати ('' — можна)
    function keep(bot, bots, stat) {
        if ((bots || []).length < 2) return 'Це єдиний бот.';
        if (bot.enabled) return 'Спершу зупиніть бота.';
        return stat && stat.open ? 'Спершу дочекайтеся закриття угод.' : '';
    }

    const ERR = { 'too many bots': `уже є ${MAX} боти, спершу приберіть одного`, 'bot running': 'спершу зупиніть цього бота', 'bot has trades': 'у бота ще є відкриті угоди',
        'last bot': 'останнього бота прибрати не можна', 'bot not found': 'цього бота вже прибрано, оновіть сторінку', 'bot required': 'ботів кілька, оновіть сторінку',
        'bad name': 'назва має бути від 1 до 40 символів', 'bad limits': 'угод має бути від 1 до 10, збиток від 0,5 до 10 %' };
    const errText = m => { const k = Object.keys(ERR).find(x => String(m).includes(x)); return k ? ERR[k] : ''; };

    const api = { MAX, LIMITS, stateOf, byBot, total, nextName, keep, errText };
    if (typeof module !== 'undefined' && module.exports) module.exports = api;
    else root.BotListCore = api;
})(typeof window !== 'undefined' ? window : globalThis);
