// Читання історії стакана (таблиця book_history: 12 монет Bybit, раз на хвилину, до 30 днів) — для «Звіту на історії» й симулятора.
// Дані відкриті, вхід не потрібен. Розбір — den-replay.js.
(function () {
    'use strict';

    const PAGE = 1000, PARALLEL = 4, TRIES = 3;
    const COINS = ['BTCUSDT', 'ETHUSDT', 'SOLUSDT', 'BNBUSDT', 'XRPUSDT', 'DOGEUSDT', 'HYPEUSDT', 'SUIUSDT', 'ADAUSDT', 'LINKUSDT', 'AVAXUSDT', 'APTUSDT'];
    const sb = () => window.scopeAuth && window.scopeAuth.client && window.scopeAuth.client();

    async function rows(query) {
        const c = sb();
        if (!c) throw new Error('немає звʼязку із сервером');
        for (let k = 1; ; k++) {
            const { data, error } = await query(c);
            if (!error) return data || [];
            if (k >= TRIES) throw new Error(error.message || 'сервер не відповів');
            await new Promise(r => setTimeout(r, 500 * k));
        }
    }

    // Перша хвилина, з якої є історія; null — її ще немає
    const since = async () => { const r = await rows(c => c.from('book_history').select('t').order('t', { ascending: true }).limit(1)); return r.length ? r[0].t : null; };

    // Знімки монети [from, to) у хвилинах → Map хвилина → знімок
    async function load(sym, from, to, { signal, tick } = {}) {
        if (!COINS.includes(sym)) throw new Error('історію стакана цієї монети Scope не збирає');
        const parts = [], out = new Map();
        for (let a = from; a < to; a += PAGE) parts.push([a, Math.min(to, a + PAGE)]);
        let next = 0;
        await Promise.all(Array.from({ length: Math.min(PARALLEL, parts.length) }, async () => {
            while (next < parts.length) {
                const [a, b] = parts[next++];
                for (const r of await rows(c => c.from('book_history').select(`t,x:d->${sym}`).gte('t', a).lt('t', b).order('t', { ascending: true }).limit(PAGE))) if (r.x) out.set(r.t, r.x);
                if (signal && signal.aborted) throw new Error('зупинено');
                if (tick) tick();
            }
        }));
        return out;
    }

    window.bookHistory = { COINS, PAGE, since, load };
})();
