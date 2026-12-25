// Читання серверного збирача ринку (функція market): таблиці market_public і formation_signals відкриті для читання без входу.
// Опитує раз на хвилину й лише поки вкладка, якій потрібні ці дані, відкрита. Розбір — market-core.js.
(function () {
    'use strict';

    const EVERY_MS = 60000, LIST = 200;
    const watchers = [];
    const sb = () => window.scopeAuth && window.scopeAuth.client && window.scopeAuth.client();

    async function rows(query) {
        const c = sb();
        if (!c) throw new Error('немає звʼязку із сервером');
        const { data, error } = await query(c);
        if (error) throw new Error(error.message || 'сервер не відповів');
        return data || [];
    }

    // Знімок { data, at } або null, якщо збирач ще нічого не записав
    async function fact(key) {
        const r = await rows(c => c.from('market_public').select('data,updated_at').eq('key', key).limit(1));
        return r.length ? { data: r[0].data, at: new Date(r[0].updated_at).getTime() } : null;
    }

    function signals(f) {
        return rows(c => {
            let q = c.from('formation_signals').select('id,symbol,type,side,style,t,entry,stop,take,status,r');
            if (f.type !== 'all') q = q.eq('type', f.type);
            if (f.style !== 'all') q = q.eq('style', f.style);
            if (f.onlyOpen) q = q.eq('status', 'open');
            return q.order('t', { ascending: false }).limit(LIST);
        });
    }

    // load викликається раз на хвилину, поки active() — так; run() — негайно (зміна фільтра). Застаріла відповідь відкидається.
    function watch(active, load) {
        let last = 0, turn = 0;
        const run = async () => {
            last = Date.now();
            const mine = ++turn;
            const apply = await load();
            if (mine === turn) apply();
        };
        watchers.push(() => { if (!document.hidden && active() && Date.now() - last >= EVERY_MS) run(); });
        return run;
    }

    window.marketServer = { LIST, fact, signals, watch };
    setInterval(() => watchers.forEach(w => w()), 1000);
})();
