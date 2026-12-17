const test = require('node:test');
const assert = require('node:assert/strict');
const Live = require('../js/feeds/exchange-live.js');
const { createExchangeFeed } = require('../js/feeds/okx-source.js');

// ---------- ті самі дані, що в тестах збирача: розбір у браузері й на сервері не має розходитись ----------
const OKX_TICK = [
    { instId: 'BTC-USDT-SWAP', last: '60000', open24h: '57000', volCcy24h: '1000' },
    { instId: 'SOL-USDT-SWAP', last: '150', open24h: '150', volCcy24h: '100' },
    { instId: 'BTC-USD-SWAP', last: '60000', open24h: '57000', volCcy24h: '5' },            // інверсний — ігноруємо
    { instId: 'BAD-USDT-SWAP', last: 'x', open24h: '1', volCcy24h: '1' }
];
const OKX_OI = [{ instId: 'BTC-USDT-SWAP', oiUsd: '123456.7' }, { instId: 'BTC-USD-SWAP', oiUsd: '5' }];
const BITGET = [
    { symbol: 'BTCUSDT', lastPr: '60000', change24h: '-0.0263', usdtVolume: '3179894326.6', holdingAmount: '35615.89', fundingRate: '0.000027', deliveryTime: null },
    { symbol: 'XYZUSDT', lastPr: '1', change24h: '0.01', usdtVolume: '5', holdingAmount: '1', fundingRate: '0', deliveryTime: '1800000000000' },
    { symbol: 'BADUSDT', lastPr: 'x', change24h: '0', usdtVolume: '1', deliveryTime: null }
];
const GATE = [
    { contract: 'BTC_USDT', last: '60000', change_percentage: '-2.5', volume_24h_quote: '8000000000', funding_rate: '0.0001', total_size: '1000000', mark_price: '60010', quanto_multiplier: '0.0001' },
    { contract: 'BTC_USD', last: '60000', change_percentage: '1', volume_24h_quote: '1', quanto_multiplier: '1' },
    { contract: 'NOMULT_USDT', last: '1', change_percentage: '1', volume_24h_quote: '1' }
];

test('okx tickers: volume in USDT, percent change, open interest joined, only USDT swaps', () => {
    assert.deepEqual(Live.parseOkx(OKX_TICK, OKX_OI), [
        { symbol: 'BTCUSDT', price: 60000, chg24: 5.26, vol24: 60000000, oi: 123457, funding: null, wallUsd: null, wallDist: null },
        { symbol: 'SOLUSDT', price: 150, chg24: 0, vol24: 15000, oi: null, funding: null, wallUsd: null, wallDist: null }
    ]);
});

test('bitget and gate tickers are parsed like in the collector', () => {
    assert.deepEqual(Live.parseBitget(BITGET).map(r => [r.symbol, r.chg24, r.oi, r.funding]), [['BTCUSDT', -2.63, 2136953400, 0.000027]]);
    assert.deepEqual(Live.parseGate(GATE).map(r => [r.symbol, r.chg24, r.vol24, r.oi, r.funding]), [['BTCUSDT', -2.5, 8000000000, 6001000, 0.0001]]);
});

// Захист від розходжень: колекторські парсери (Node, ESM) і браузерні на однакових даних дають однакові числа
test('browser parsers agree with the collector parsers on the same data', async () => {
    const okx = await import('../collector/okx.mjs');
    const bitget = await import('../collector/bitget.mjs');
    const gate = await import('../collector/gate.mjs');
    const sizes = okx.parseInstruments([{ instId: 'BTC-USDT-SWAP', state: 'live', ctVal: '0.01' }, { instId: 'SOL-USDT-SWAP', state: 'live', ctVal: '1' }]);
    const toRow = c => ({ symbol: c.s, price: c.last, chg24: c.chg24h, vol24: c.volUsd, oi: c.oiUsd ?? null, funding: c.fund ?? null });
    const pick = r => ({ symbol: r.symbol, price: r.price, chg24: r.chg24, vol24: r.vol24, oi: r.oi, funding: r.funding });
    const oiMap = okx.parseOpenInterest(OKX_OI);
    assert.deepEqual(Live.parseOkx(OKX_TICK, OKX_OI).map(pick),
        okx.parseTickers(OKX_TICK, sizes).map(t => toRow({ s: t.s, last: t.last, chg24h: t.chg24h, volUsd: t.volUsd, oiUsd: oiMap[t.id], fund: null })));
    assert.deepEqual(Live.parseBitget(BITGET).map(pick), bitget.parseTickers(BITGET).map(toRow));
    assert.deepEqual(Live.parseGate(GATE).map(pick), gate.parseTickers(GATE).map(toRow));
});

test('createLive: only OKX, Bitget and Gate; MEXC (no CORS) has no live reader', () => {
    assert.deepEqual(Live.SUPPORTED.sort(), ['bitget', 'gate', 'okx']);
    assert.equal(Live.createLive('mexc', async () => ({})), null);
});

const json = body => ({ ok: true, json: async () => body });
test('createLive reads the right public endpoints and rejects exchange errors', async () => {
    const urls = [];
    const fetchImpl = async u => { urls.push(u); return u.includes('open-interest') ? json({ code: '0', data: OKX_OI }) : json({ code: '0', data: OKX_TICK }); };
    const rows = await Live.createLive('okx', fetchImpl)();
    assert.equal(rows.length, 2);
    assert.deepEqual(urls.sort(), ['https://www.okx.com/api/v5/market/tickers?instType=SWAP', 'https://www.okx.com/api/v5/public/open-interest?instType=SWAP']);
    await assert.rejects(Live.createLive('bitget', async () => json({ code: '40001', msg: 'bad' }))(), /помилкою/);
    await assert.rejects(Live.createLive('gate', async () => json({ label: 'ERR' }))(), /помилкою/);
    await assert.rejects(Live.createLive('gate', async () => ({ ok: false, status: 429 }))(), /HTTP 429/);
});

// ---------- перемикання «живе → знімок» у потоці ----------
const SNAP = { ts: 1_000_000, ex: 'okx', coins: [{ s: 'BTCUSDT', last: 1, chg24h: 0, volUsd: 1, oiUsd: null, fund: null }], walls: {} };
function feed(opts) {
    const log = { rows: [], statuses: [], modes: [] };
    const f = createExchangeFeed({
        ex: 'okx', now: () => log.now, onRows: (r, age, mode) => { log.rows.push(r.length); log.modes.push(mode); }, onStatus: (s, d) => log.statuses.push([s, d]),
        fetchImpl: async () => { log.snapFetches = (log.snapFetches || 0) + 1; return { ok: true, json: async () => SNAP }; }, ...opts
    });
    log.now = SNAP.ts + 60_000;
    return { f, log };
}

test('live data is used first and the snapshot file is not even requested', async () => {
    const { f, log } = feed({ live: async () => [{ symbol: 'BTCUSDT' }] });
    await f.poll();
    assert.deepEqual(log.modes, ['live']);
    assert.deepEqual(log.statuses, [['live', '']]);
    assert.equal(log.snapFetches || 0, 0);
});

test('when the live read fails the snapshot is shown with the reason; the live read is not hammered', async () => {
    let liveCalls = 0;
    const { f, log } = feed({ live: async () => { liveCalls++; throw new Error('HTTP 403'); } });
    await f.poll();
    assert.deepEqual(log.modes, ['snapshot']);
    log.now += 10_000; await f.poll();                                    // 10 с потому: ні живе, ні знімок повторно не запитуються
    assert.equal(liveCalls, 1);
    assert.equal(log.snapFetches, 1);
    log.now += 60_000; await f.poll();                                    // за хвилину — нова спроба обох
    assert.equal(liveCalls, 2);
    assert.equal(log.snapFetches, 2);
});

test('an old snapshot after a failed live read says why, with the age in hours', async () => {
    const { f, log } = feed({ live: async () => { throw new Error('Failed to fetch'); } });
    log.now = SNAP.ts + 5 * 3600_000 + 12 * 60_000;
    await f.poll();
    assert.equal(log.statuses[0][0], 'reconnecting');
    assert.match(log.statuses[0][1], /застаріли на 5 год 12 хв/);
    assert.match(log.statuses[0][1], /Failed to fetch/);
});

test('a brief live failure keeps the fresh live rows instead of replacing them with an old snapshot', async () => {
    let fail = false;
    const { f, log } = feed({ live: async () => { if (fail) throw new Error('timeout'); return [{ symbol: 'BTCUSDT' }]; } });
    await f.poll();
    fail = true; log.now += 10_000; await f.poll();
    assert.deepEqual(log.modes, ['live']);                                // рядки не підмінено
    assert.equal(log.statuses[1][0], 'reconnecting');
    assert.equal(log.snapFetches || 0, 0);
});
