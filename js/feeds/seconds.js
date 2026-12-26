// Секундні свічки (1s, 5s, 15s) для великого графіка «Монет». Біржі ф'ючерсів готових секундних свічок не дають,
// тому збираємо їх з публічних угод лише однієї відкритої монети: Binance — останні угоди з REST і далі WebSocket aggTrade,
// Bybit — опитування recent-trade. Мережа підміняється параметрами (tests/seconds.test.js).
(function (root) {
    'use strict';

    const SEC_TFS = { '1s': 1, '5s': 5, '15s': 15 };
    const CAP = 3600;                    // година секундних свічок
    const PAGE = 1000;                   // угод за запит (максимум обох бірж)
    const OLDER_PAGES = 3;               // ще стільки сторінок назад на Binance (вага запиту 20)
    const START_DELAY = 400;             // монети гортають пробілом: не вантажимо ті, що промайнули
    const SILENCE = 60e3, POLL = 3000, RETRY_MIN = 2000, RETRY_MAX = 30000, TIMEOUT = 8000;
    const REST = { binance: 'https://fapi.binance.com/fapi/v1/aggTrades', bybit: 'https://api.bybit.com/v5/market/recent-trade' };
    const WS_BASE = 'wss://fstream.binance.com/market/stream?streams=';
    const isSec = tf => Object.prototype.hasOwnProperty.call(SEC_TFS, tf);

    // Угода → { id, t, p, q, buy }; m = true означає, що покупець стояв у стакані, тобто ринкова угода — продаж
    const fromBinance = x => ({ id: +x.a, t: +x.T, p: +x.p, q: +x.q, buy: !x.m });
    const fromBybit = x => ({ id: x.execId, t: +x.time, p: +x.price, q: +x.size, buy: x.side === 'Buy' });
    const good = x => x.p > 0 && x.q > 0 && x.t > 0;

    // Додає угоду до секундних свічок; секунди без угод — рівні свічки за останньою ціною
    function addTrade(list, x) {
        const time = Math.floor(x.t / 1000) * 1000, usd = x.p * x.q, buy = x.buy ? usd : 0;
        const fresh = () => ({ time, open: x.p, high: x.p, low: x.p, close: x.p, vol: x.q, quote: usd, buy });
        const last = list[list.length - 1];
        if (!last || time - last.time > CAP * 1000) { list.length = 0; list.push(fresh()); return list; }
        if (time > last.time) {
            for (let t = last.time + 1000; t < time; t += 1000) list.push({ time: t, open: last.close, high: last.close, low: last.close, close: last.close, vol: 0, quote: 0, buy: 0 });
            list.push(fresh());
            if (list.length > CAP) list.splice(0, list.length - CAP);
            return list;
        }
        const i = list.length - 1 - (last.time - time) / 1000;       // спізніла угода (таке буває при опитуванні)
        if (i < 0) return list;
        const c = list[i];
        list[i] = { ...c, high: Math.max(c.high, x.p), low: Math.min(c.low, x.p), close: i === list.length - 1 ? x.p : c.close, vol: c.vol + x.q, quote: c.quote + usd, buy: c.buy + buy };
        return list;
    }

    function group(list, sec) {
        if (sec === 1) return list.slice();
        const out = [], span = sec * 1000;
        for (const c of list) {
            const time = Math.floor(c.time / span) * span, g = out[out.length - 1];
            if (g && g.time === time) { g.high = Math.max(g.high, c.high); g.low = Math.min(g.low, c.low); g.close = c.close; g.vol += c.vol; g.quote += c.quote; g.buy += c.buy; }
            else out.push({ ...c, time });
        }
        if (out.length > 1 && list[0].time !== out[0].time) out.shift();   // неповна перша свічка
        return out;
    }

    function createSeconds(options) {
        const o = { now: Date.now, fetchImpl: (...a) => root.fetch(...a), WebSocketImpl: root.WebSocket, onChange: () => {}, ...options };
        let key = '', gen = 0, list = [], status = 'off', socket = null, timers = new Set(), attempt = 0;
        const later = (fn, ms) => { const g = gen, t = setTimeout(() => { timers.delete(t); if (g === gen) fn(g); }, ms); timers.add(t); };

        async function json(url) {
            const ctl = new AbortController(), t = setTimeout(() => ctl.abort(), TIMEOUT);
            try {
                const r = await o.fetchImpl(url, { signal: ctl.signal });
                if (!r.ok) throw new Error('HTTP ' + r.status);
                return await r.json();
            } finally { clearTimeout(t); }
        }
        function halt() {
            gen++;
            timers.forEach(t => clearTimeout(t)); timers.clear();
            if (socket) { socket.onclose = null; socket.onmessage = null; try { socket.close(); } catch (e) { /* вже закрито */ } socket = null; }
        }
        function retry(run) {
            halt();
            status = 'error'; o.onChange();
            later(run, Math.min(RETRY_MAX, RETRY_MIN * 2 ** attempt++));
        }

        async function binanceHistory(sym) {
            const page = async q => (await json(`${REST.binance}?symbol=${sym}&limit=${PAGE}${q}`)).map(fromBinance).filter(good);
            const last = await page('');
            if (last.length < PAGE) return last;
            const from = Array.from({ length: OLDER_PAGES }, (_, i) => last[0].id - PAGE * (i + 1)).filter(id => id > 0);
            const older = await Promise.all(from.map(id => page('&fromId=' + id).catch(() => null)));
            const cut = older.indexOf(null);                             // сторінка не прийшла — старіші за неї лишили б дірку
            return [...(cut < 0 ? older : older.slice(0, cut)).reverse().flat(), ...last];
        }
        function runBinance(sym) {
            const g = gen; let buffer = [], lastId = -1, heard = o.now();
            const apply = x => { if (good(x) && x.id > lastId) { lastId = x.id; addTrade(list, x); } };
            const ws = socket = new o.WebSocketImpl(`${WS_BASE}${sym.toLowerCase()}@aggTrade`);
            ws.onmessage = ev => {
                let d; try { d = JSON.parse(ev.data).data; } catch (e) { return; }
                if (!d || d.s !== sym) return;
                heard = o.now(); attempt = 0;
                const x = fromBinance(d);
                if (buffer) buffer.push(x); else { apply(x); o.onChange(); }
            };
            ws.onclose = () => retry(() => runBinance(sym));
            const watch = () => { if (o.now() - heard > SILENCE) retry(() => runBinance(sym)); else later(watch, 10e3); };
            later(watch, 10e3);
            // Спершу сокет, потім історія: угоди між ними чекають у buffer, тож розриву немає
            ws.onopen = async () => {
                let past = null;
                try { past = await binanceHistory(sym); } catch (e) { /* без історії графік почнеться з цієї миті */ }
                if (g !== gen) return;
                list = []; (past || []).forEach(apply); buffer.forEach(apply); buffer = null;
                status = past ? 'live' : 'nohistory'; o.onChange();
            };
        }
        function runBybit(sym) {
            let seen = new Set();
            const poll = async g => {
                try {
                    const j = await json(`${REST.bybit}?category=linear&symbol=${sym}&limit=${PAGE}`);
                    if (g !== gen) return;
                    if (!j || j.retCode !== 0) throw new Error('Bybit');
                    const all = j.result.list.map(fromBybit).filter(good).reverse();       // новіші першими → старіші першими
                    if (seen.size && all.length && !all.some(x => seen.has(x.id))) list = [];   // між опитуваннями минуло понад 1000 угод: без дірок
                    all.filter(x => !seen.has(x.id)).forEach(x => addTrade(list, x));
                    seen = new Set(all.map(x => x.id)); status = 'live'; attempt = 0;
                    o.onChange(); later(poll, POLL);
                } catch (e) { if (g === gen) retry(() => runBybit(sym)); }
            };
            poll(gen);
        }

        function watch(sym, source) {
            const next = `${source}|${sym}`;
            if (key === next) return;
            stop(); key = next; status = 'loading';
            later(() => (source === 'bybit' ? runBybit : runBinance)(sym), START_DELAY);
        }
        function stop() { halt(); key = ''; list = []; status = 'off'; attempt = 0; }
        return { watch, stop, candles: tf => group(list, SEC_TFS[tf] || 1), info: () => ({ status, minutes: list.length / 60, key }) };
    }

    const api = { SEC_TFS, isSec, addTrade, group, createSeconds, CAP };
    if (typeof module !== 'undefined' && module.exports) module.exports = api;
    else root.SecondsFeed = api;
})(typeof window !== 'undefined' ? window : globalThis);
