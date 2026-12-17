// Пробний Cloudflare Worker для збирача Okavo Scope: чи відповідають біржі на запити з мережі Cloudflare.
// Лише публічні GET-запити до бірж, без ключів, без даних користувача, нічого не зберігає.
// Як запустити: Cloudflare → Create → Import a repository → Koloss10/cryptoscreener, Project name: cf-probe, Root directory: cf-probe
// (або вставити цей файл у редактор коду Worker). Потім відкрити адресу *.workers.dev. Видалити Worker після перевірки.
// Відповідь — простий текст (або JSON з ?format=json): звідки пішли запити (colo, країна) і для кожної адреси статус, час, розмір відповіді.
// Процесорний час (ліміт 10 мс на безкоштовному плані) видно в панелі: Worker → Metrics → CPU time.

const TARGETS = [
    ['binance fapi ticker', 'https://fapi.binance.com/fapi/v1/ticker/24hr?symbol=BTCUSDT'],
    ['binance fapi depth 1000', 'https://fapi.binance.com/fapi/v1/depth?symbol=BTCUSDT&limit=1000'],
    ['binance fapi all tickers', 'https://fapi.binance.com/fapi/v1/ticker/24hr'],
    ['binance fapi open interest', 'https://fapi.binance.com/fapi/v1/openInterest?symbol=BTCUSDT'],
    ['binance spot ticker', 'https://api.binance.com/api/v3/ticker/24hr?symbol=BTCUSDT'],
    ['bybit linear tickers', 'https://api.bybit.com/v5/market/tickers?category=linear'],
    ['bybit orderbook', 'https://api.bybit.com/v5/market/orderbook?category=linear&symbol=BTCUSDT&limit=200'],
    ['okx swap tickers', 'https://www.okx.com/api/v5/market/tickers?instType=SWAP'],
    ['bitget tickers', 'https://api.bitget.com/api/v2/mix/market/tickers?productType=USDT-FUTURES'],
    ['gate futures tickers', 'https://api.gateio.ws/api/v4/futures/usdt/tickers'],
    ['mexc futures ticker', 'https://contract.mexc.com/api/v1/contract/ticker'],
];

async function probe([name, url]) {
    const t0 = Date.now();                        // у Workers годинник рухається лише під час очікування мережі — для часу запиту цього досить
    try {
        const r = await fetch(url, { headers: { 'user-agent': 'okavo-scope-probe' }, signal: AbortSignal.timeout(10000) });
        const text = await r.text();
        let note = '';
        if (r.status !== 200) note = text.slice(0, 160).replace(/\s+/g, ' ');
        return { name, status: r.status, ms: Date.now() - t0, bytes: text.length, note };
    } catch (e) {
        return { name, status: 'error', ms: Date.now() - t0, note: String(e && e.message || e).slice(0, 160) };
    }
}

export default {
    async fetch(request) {
        const results = await Promise.all(TARGETS.map(probe));
        const cf = request.cf || {};
        const body = { checkedAt: new Date().toISOString(), colo: cf.colo || null, country: cf.country || null, results };
        if (new URL(request.url).searchParams.get('format') === 'json') {
            return new Response(JSON.stringify(body, null, 2), { headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' } });
        }
        // Простий текст: по рядку на адресу (легко читати й людині, й інструментам)
        const lines = [`checkedAt=${body.checkedAt} colo=${body.colo} country=${body.country} count=${results.length}`]
            .concat(results.map((r, i) => `${i + 1}. ${r.name} :: status=${r.status} ms=${r.ms} bytes=${r.bytes ?? '-'}${r.note ? ' :: ' + r.note.replace(/[^\x20-\x7E]+/g, ' ').slice(0, 120) : ''}`));
        return new Response(lines.join('\n') + '\n', { headers: { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store' } });
    },
};
