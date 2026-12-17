// Потік ринку для всіх розділів Scope: 1m-свічки й метрики топ-40 USDT-ф'ючерсів Binance (feed.js, metrics.js).
// Якщо Binance Futures не відповідає (блок за регіоном, збій), рядки й свічки береться із запасного джерела Bybit
// (bybit-feed.js), доки Binance не запрацює. Інші модулі читають window.liveFeed і подію scope:rows.
// Виділено зі старої вкладки «Скринер»-таблиці (live.js) 17.12.2026.
(function () {
    'use strict';

    const STORE_KEY = 'cs_live_v1';             // той самий ключ, що й раніше: лишається вибір «лише крипто»
    const FALLBACK_AFTER_MS = 10000;            // Binance мовчить довше — вмикаємо Bybit, навіть якщо явної помилки ще немає
    const state = { cryptoOnly: true, rows: [], status: 'connecting', detail: '', notice: '', fb: { feed: null, rows: [] } };

    function load() {
        try {
            const saved = JSON.parse(localStorage.getItem(STORE_KEY) || 'null');
            if (saved && typeof saved.cryptoOnly === 'boolean') state.cryptoOnly = saved.cryptoOnly;
        } catch (e) { /* пошкоджене сховище — типові значення */ }
    }

    const emitRows = rows => window.dispatchEvent(new CustomEvent('scope:rows', { detail: rows }));
    const usingFallback = () => !state.rows.length && state.fb.rows.length > 0;

    let fbTimer = null;
    function stopFallback() {
        clearTimeout(fbTimer); fbTimer = null;
        if (state.fb.feed) state.fb.feed.stop();
        state.fb = { feed: null, rows: [] };
    }
    function startFallback() {
        if (state.fb.feed || state.rows.length || !window.BybitFeed) return;
        const fb = window.BybitFeed.createBybitFeed({
            Metrics: window.Metrics,
            fetchImpl: (u, o) => fetch(u, o),
            onRows: rows => { if (state.fb.feed !== fb) return; state.fb.rows = rows; if (!state.rows.length) emitRows(rows); },
            onStatus: () => {}
        });
        state.fb.feed = fb;
        fb.start();
    }

    function startFeed() {
        if (window.liveFeed) window.liveFeed.stop();
        stopFallback();
        state.rows = []; state.status = 'connecting'; state.detail = ''; state.notice = '';
        const feed = window.Feed.createFeed({
            Metrics: window.Metrics,
            fetchImpl: (u, o) => fetch(u, o),
            WebSocketImpl: window.WebSocket,
            now: () => Date.now(),
            includeTradfi: !state.cryptoOnly,
            onRows: rows => {
                state.rows = rows;
                if (rows.length && state.fb.feed) stopFallback();        // Binance запрацював — запасне джерело більше не потрібне
                emitRows(rows);
            },
            onStatus: (s, detail) => {
                state.status = s; state.detail = s === 'live' ? '' : (detail || state.detail);
                if (s !== 'live' && s !== 'connecting' && !state.rows.length) startFallback();
            },
            onNotice: msg => { state.notice = msg; }
        });
        window.liveFeed = {
            start: () => feed.start(),
            stop: () => { feed.stop(); stopFallback(); },
            tick: () => feed.tick(),
            getRows: () => (usingFallback() ? state.fb.feed.getRows() : feed.getRows()),
            getCandles: sym => (usingFallback() ? state.fb.feed.getCandles(sym) : feed.getCandles(sym)),
            source: () => (usingFallback() ? 'bybit' : 'binance'),
            status: () => (usingFallback() ? 'live' : state.status)
        };
        feed.start();
        fbTimer = setTimeout(() => { if (!state.rows.length) startFallback(); }, FALLBACK_AFTER_MS);
    }

    window.addEventListener('DOMContentLoaded', () => { load(); startFeed(); });
})();
