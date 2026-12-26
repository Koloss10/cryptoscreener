// Тести книг семи бірж (exchange-books.js): node --test tests/
const { test } = require('node:test');
const assert = require('node:assert/strict');
const X = require('../js/feeds/exchange-books.js');
const near = (a, b) => assert.ok(Math.abs(a - b) < 1e-9, `${a} ≈ ${b}`);
const ok = body => ({ ok: true, status: 200, json: async () => body });
const fake = routes => { const calls = []; return { calls, fetchImpl: async (u, o) => { calls.push([u, o && o.body]); for (const [k, v] of routes) if (u.includes(k)) return typeof v === 'number' ? { ok: false, status: v } : ok(v); throw new Error('неочікувано ' + u); } }; };

test('market names: contracts with 1000 in the name map to each exchange', () => {
    assert.deepEqual(X.market('okx', '1000PEPEUSDT'), { id: 'PEPE-USDT-SWAP', k: 1000 });
    assert.deepEqual(X.market('gate', 'BTCUSDT'), { id: 'BTC_USDT', k: 1 });
    assert.deepEqual(X.market('hyper', '1000PEPEUSDT'), { id: 'kPEPE', k: 1 });
    assert.deepEqual(X.market('bybit', '1000PEPEUSDT'), { id: '1000PEPEUSDT', k: 1 });
    assert.equal(X.market('hyper', '1000000MOGUSDT'), null);
    assert.equal(X.market('okx', 'BTC/USDT'), null); assert.equal(X.market('evil', 'BTCUSDT'), null);
});

test('OKX and Gate sizes are contracts: turned into coins, sizes are read once', async () => {
    const f = fake([['/public/instruments', { data: [{ instId: 'BTC-USDT-SWAP', ctVal: '0.01' }] }], ['/market/books', { code: '0', data: [{ bids: [['99', '100', '0', '1']], asks: [['101', '200', '0', '1']] }] }],
        ['/tickers', [{ contract: 'PEPE_USDT', quanto_multiplier: '10000' }]], ['/order_book', { bids: [{ p: '0.01', s: 5 }], asks: [{ p: '0.02', s: 7 }] }]]);
    const b = X.createBooks(f);
    const o = await b.load('okx', 'BTCUSDT'); await b.load('okx', 'BTCUSDT');
    assert.deepEqual(o, { bids: [[99, 1]], asks: [[101, 2]] });
    assert.equal(f.calls.filter(c => c[0].includes('instruments')).length, 1);
    const g = await b.load('gate', '1000PEPEUSDT');
    near(g.bids[0][0], 10); near(g.bids[0][1], 50);                  // 5 контрактів × 10 000 PEPE / 1000; сума $ та сама: 500
    assert.equal(await b.load('gate', 'NOPEUSDT'), null);
});

test('the other exchanges: formats, sorting best first, Hyperliquid by POST', async () => {
    const f = fake([['bitget', { code: '00000', data: { bids: [[98, 1], [99, 2]], asks: [[102, 1], [101, 3]] } }], ['hyperliquid', { levels: [[{ px: '99', sz: '1', n: 1 }], [{ px: '100', sz: '2', n: 1 }]] }],
        ['bybit', { retCode: 0, result: { b: [['99', '1']], a: [['100', '1']] } }], ['asterdex', { bids: [['99', '1']], asks: [['100', '0'], ['101', '1']] }], ['binance', { bids: [['99', '1']], asks: [['100', '1']] }]]);
    const b = X.createBooks(f);
    const g = await b.load('bitget', 'BTCUSDT'); assert.equal(g.bids[0][0], 99); assert.equal(g.asks[0][0], 101);
    assert.deepEqual((await b.load('hyper', 'BTCUSDT', { wide: true })).asks, [[100, 2]]);
    assert.deepEqual(JSON.parse(f.calls.at(-1)[1]), { type: 'l2Book', coin: 'BTC', nSigFigs: 4 });
    assert.ok(await b.load('bybit', 'BTCUSDT')); assert.ok(await b.load('binance', 'BTCUSDT'));
    assert.deepEqual((await b.load('aster', 'BTCUSDT')).asks, [[101, 1]]);
});

test('unknown coin is null, a server failure is an error, failed sizes are asked again', async () => {
    assert.equal(await X.createBooks(fake([['asterdex', 400]])).load('aster', 'NOPEUSDT'), null);
    assert.equal(await X.createBooks(fake([['bybit', { retCode: 10001 }]])).load('bybit', 'NOPEUSDT'), null);
    await assert.rejects(X.createBooks(fake([['asterdex', 500]])).load('aster', 'BTCUSDT'), /HTTP 500/);
    const f = fake([['/public/instruments', 503]]), b = X.createBooks(f);
    await assert.rejects(b.load('okx', 'BTCUSDT')); await assert.rejects(b.load('okx', 'BTCUSDT'));
    assert.equal(f.calls.length, 2);
});
