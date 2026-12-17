// Запасне джерело Bybit з підробленим fetch: node --test tests/
const { test, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const Metrics = require('../js/shell/metrics.js');
const { createBybitFeed, pickTickers, parseKlines, BASE } = require('../js/feeds/bybit-feed.js');

const feeds = [];
afterEach(() => { feeds.splice(0).forEach(f => f.stop()); });

const tk = (symbol, turnover, pcnt = '0.015', fr = '0.0001') => ({ symbol, lastPrice: '10', price24hPcnt: pcnt, turnover24h: String(turnover), fundingRate: fr });
// newest first, як віддає Bybit
const kl = (n, endMin = 1000) => Array.from({ length: n }, (_, i) => {
    const t = (endMin - i) * 60000;
    return [String(t), '10', '11', '9', String(10 + (n - i) * 0.01), '1', '100'];
});

function setup(extra = {}) {
    const calls = [];
    const fetchImpl = async url => {
        calls.push(url);
        if (extra.fail && extra.fail(url)) return { ok: false, status: 403, json: async () => ({}) };
        if (url.includes('/tickers')) return { ok: true, json: async () => ({ retCode: 0, result: { list: [tk('AAAUSDT', 300), tk('BBBUSDT', 500), tk('CCCUSDC', 999), tk('DDD-26DEC25', 900), tk('EEEUSDT', 100)] } }) };
        const limit = +new URL(url).searchParams.get('limit');
        return { ok: true, json: async () => ({ retCode: 0, result: { list: kl(limit, extra.endMin ? extra.endMin() : 1000) } }) };
    };
    const rows = [], statuses = [];
    const feed = createBybitFeed({ Metrics, fetchImpl, topN: 2, refreshMs: 1e9, onRows: r => rows.push(r), onStatus: (s, d) => statuses.push([s, d]) });
    feeds.push(feed);
    return { feed, calls, rows, statuses };
}

test('pickTickers: лише USDT-перпетуали, за обігом, 24г у відсотках і фандинг', () => {
    const p = pickTickers([tk('AAAUSDT', 300, '-0.02'), tk('BBBUSDT', 500), tk('CCCUSDC', 999), tk('XX-26DEC25', 1e9)], 5);
    assert.deepEqual(p.map(x => x.symbol), ['BBBUSDT', 'AAAUSDT']);
    assert.equal(+p[1].ticker.priceChangePercent, -2);
    assert.equal(p[0].ticker.quoteVolume, '500');
    assert.equal(p[0].funding, 0.0001);
    assert.deepEqual(pickTickers(null, 5), []);
});

test('parseKlines: новіші першими → старіші першими, зіпсовані відкидаються', () => {
    const c = parseKlines([['120000', '1', '2', '0.5', '1.5', '3', '4'], ['60000', '1', '1', '1', '1', '1', '1'], ['x', '1', '1', '1', '0', '1', '1']]);
    assert.deepEqual(c.map(x => x.time), [60000, 120000]);
    assert.equal(c[1].quote, 4);
});

test('перший запуск: топ-N за обігом, повна історія, «Наживо» і рядки метрик', async () => {
    const { feed, calls, rows, statuses } = setup();
    await feed.tick();
    assert.ok(calls.every(u => u.startsWith(BASE)));
    assert.ok(calls.some(u => u.includes('symbol=BBBUSDT') && u.includes('limit=480')));
    assert.ok(!calls.some(u => u.includes('EEEUSDT')));                           // поза топ-2
    assert.equal(feed.getCandles('AAAUSDT').length, 480);
    assert.ok(feed.getCandles('AAAUSDT')[0].time < feed.getCandles('AAAUSDT')[479].time);
    assert.ok(statuses.some(s => s[0] === 'live'));
    const last = rows[rows.length - 1];
    assert.deepEqual(last.map(r => r.symbol), ['BBBUSDT', 'AAAUSDT']);
    assert.equal(last[0].chg24, 1.5);
    assert.equal(last[0].funding, 0.0001);
    assert.ok(last[0].natr5 > 0);
});

test('оновлення дочитує лише хвіст і додає нові хвилини', async () => {
    let end = 1000;
    const { feed, calls } = setup({ endMin: () => end });
    await feed.tick();
    const n0 = calls.length;
    end = 1002;
    await feed.tick();
    const later = calls.slice(n0).filter(u => u.includes('/kline'));
    assert.ok(later.length && later.every(u => u.includes('limit=3')));
    const c = feed.getCandles('AAAUSDT');
    assert.equal(c.length, 480);                                                  // обрізано до historyCap
    assert.equal(c[c.length - 1].time, 1002 * 60000);
});

test('Bybit недоступний: статус помилки з причиною, рядків немає', async () => {
    const { feed, rows, statuses } = setup({ fail: () => true });
    await feed.tick();
    assert.deepEqual(statuses[statuses.length - 1], ['error', 'HTTP 403']);
    assert.equal(rows.length, 0);
    assert.deepEqual(feed.getRows(), []);
});

test('після stop() відповіді, що ще летять, нічого не змінюють', async () => {
    const { feed, rows } = setup();
    const p = feed.tick();
    feed.stop();
    await p;
    assert.equal(rows.length, 0);
});
