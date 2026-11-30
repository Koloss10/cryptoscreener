// Джерела-знімки (OKX, Bitget, Gate, MEXC) для скринера: читає файл, який раз на 5 хв кладе збирач (collector/*.mjs) у гілку data.
// Без ключів і акаунта. Мережа підміняється параметрами (tests/okx-source.test.js).
(function (root) {
    'use strict';

    const EXCHANGES = ['okx', 'bitget', 'gate', 'mexc'];
    // «5 год 12 хв», «40 хв»
    const fmtAge = ms => { const m = Math.round(ms / 60000); return m >= 60 ? `${Math.floor(m / 60)} год ${m % 60} хв` : `${m} хв`; };
    const urlLatest = ex => `https://raw.githubusercontent.com/Koloss10/cryptoscreener/data/${ex}/latest.json`;
    const LIVE_INTERVAL_MS = 10000;     // пряме читання тікерів: раз на 10 с
    const DEFAULTS = {
        liveRetryMs: 60000,        // після збою прямого читання — не частіше за раз на хвилину
        keepLiveMs: 60000,         // стільки тримаємо останні живі дані, не підміняючи їх знімком
        snapEveryMs: 60000,        // знімок збирача читаємо не частіше за раз на хвилину
        intervalMs: 60000,         // знімок (для прямого читання — LIVE_INTERVAL_MS)
        staleMs: 15 * 60000,       // знімок старший за це вважаємо застарілим
        fetchTimeoutMs: 10000
    };

    // Знімок → рядки таблиці. Стіна — найбільша заявка стакана (обидва боки); для монет без знімка стакана — null.
    function parseSnapshot(snap, ex) {
        if (!snap || snap.ex !== ex || !Array.isArray(snap.coins) || !Number.isFinite(snap.ts)) throw new Error('невірний формат знімка');
        const walls = snap.walls || {};
        return snap.coins.map(c => {
            const w = walls[c.s];
            const all = w ? [...(w.bids || []), ...(w.asks || [])] : [];
            const top = all.reduce((best, x) => (!best || x.usd > best.usd ? x : best), null);
            return {
                symbol: c.s, price: c.last, chg24: c.chg24h, vol24: c.volUsd, oi: c.oiUsd ?? null, funding: c.fund ?? null,
                wallUsd: top ? top.usd : null, wallDist: top ? top.dist : null
            };
        });
    }

    function createExchangeFeed(options) {
        if (!EXCHANGES.includes(options.ex)) throw new Error('невідома біржа: ' + options.ex);
        const o = { ...DEFAULTS, url: urlLatest(options.ex), intervalMs: options.live ? LIVE_INTERVAL_MS : DEFAULTS.intervalMs, ...options };
        let timer = null, running = false, generation = 0;

        async function fetchSnapshot() {
            const ctl = typeof AbortController !== 'undefined' ? new AbortController() : null;
            const t = ctl ? setTimeout(() => ctl.abort(), o.fetchTimeoutMs) : null;
            try {
                const r = await o.fetchImpl(o.url, ctl ? { signal: ctl.signal, cache: 'no-store' } : undefined);
                if (!r.ok) throw new Error('HTTP ' + r.status);
                return await r.json();
            } finally { if (t) clearTimeout(t); }
        }

        // Режими: 'live' — пряме читання API біржі з браузера (o.live), 'snapshot' — файл збирача з гілки data.
        // Пряме читання пробуємо першим; збій → знімок (не частіше раз на snapEveryMs), пряме повторюємо не раніше ніж через liveRetryMs.
        let nextLiveAt = 0, nextSnapAt = 0, lastLiveAt = -Infinity, liveError = '';

        async function pollLive(gen, t) {
            try {
                const rows = await o.live();
                if (gen !== generation) return true;
                if (!rows || !rows.length) throw new Error('порожня відповідь');
                lastLiveAt = t; liveError = '';
                o.onRows(rows, 0, 'live');
                o.onStatus('live', '');
            } catch (e) {
                if (gen !== generation) return true;
                liveError = e.message;
                nextLiveAt = t + o.liveRetryMs;
                // щойно були свіжі живі дані: не підміняємо їх застарілим знімком, лише показуємо збій зʼєднання
                if (t - lastLiveAt < o.keepLiveMs) { o.onStatus('reconnecting', `пряме читання ${o.ex.toUpperCase()} перервано (${e.message}), повторюю`); return true; }
                return false;
            }
            return true;
        }

        async function pollSnapshot(gen, t) {
            if (t < nextSnapAt) return;
            nextSnapAt = t + o.snapEveryMs;
            try {
                const snap = await fetchSnapshot();
                if (gen !== generation) return;
                const rows = parseSnapshot(snap, o.ex);
                const ageMs = o.now() - snap.ts;
                o.onRows(rows, ageMs, 'snapshot');
                const why = liveError ? ` Пряме читання API біржі не вдалось (${liveError}).` : '';
                if (ageMs > o.staleMs) o.onStatus('reconnecting', `дані ${o.ex.toUpperCase()} зі знімка збирача застаріли на ${fmtAge(ageMs)}: GitHub запускає збирач за розкладом нерегулярно.${why}`);
                else o.onStatus('live', '');
            } catch (e) {
                if (gen !== generation) return;
                nextSnapAt = 0;
                o.onStatus('error', `не вдалося отримати дані ${o.ex.toUpperCase()} (${e.message})${liveError ? `; пряме читання теж: ${liveError}` : ''}`);
            }
        }

        async function poll() {
            const gen = generation, t = o.now();
            if (o.live && t >= nextLiveAt && await pollLive(gen, t)) return;
            if (o.live && t < nextLiveAt && t - lastLiveAt < o.keepLiveMs) return;       // живі дані ще свіжі: чекаємо наступної спроби
            await pollSnapshot(gen, t);
        }

        function start() {
            if (running) return;
            running = true;
            poll();
            timer = setInterval(poll, o.intervalMs);
        }
        function stop() { running = false; generation++; if (timer) clearInterval(timer); timer = null; }
        return { start, stop, poll };
    }

    const api = { EXCHANGES, urlLatest, parseSnapshot, createExchangeFeed, createOkxFeed: opts => createExchangeFeed({ ex: 'okx', ...opts }) };
    if (typeof module !== 'undefined' && module.exports) module.exports = api;
    else root.OkxSource = api;
})(typeof window !== 'undefined' ? window : globalThis);
