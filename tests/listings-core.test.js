// Юніт-тести лістингів: node --test tests/
const test = require('node:test');
const assert = require('node:assert/strict');
const L = require('../js/listings/listings-core.js');

const NOW = Date.UTC(2026, 11, 16, 12, 0, 0), DAY = L.DAY;
const bin = { symbols: [
    { symbol: 'NEWUSDT', contractType: 'PERPETUAL', quoteAsset: 'USDT', status: 'TRADING', onboardDate: NOW - 2 * 3600e3 },
    { symbol: 'OLDUSDT', contractType: 'PERPETUAL', quoteAsset: 'USDT', status: 'TRADING', onboardDate: NOW - 40 * DAY },
    { symbol: 'BTCUSDT_261226', contractType: 'CURRENT_QUARTER', quoteAsset: 'USDT', status: 'TRADING', onboardDate: NOW },
    { symbol: 'DEADUSDT', contractType: 'PERPETUAL', quoteAsset: 'USDT', status: 'SETTLING', onboardDate: NOW },
    { symbol: 'XUSDC', contractType: 'PERPETUAL', quoteAsset: 'USDC', status: 'TRADING', onboardDate: NOW }
] };
const byb = (list, next = '') => ({ retCode: 0, result: { list, nextPageCursor: next } });

test('parsers keep only trading USDT perpetuals', () => {
    assert.deepEqual(L.parseBinance(bin).map(x => x.symbol), ['NEWUSDT', 'OLDUSDT']);
    const p = L.parseBybit(byb([
        { symbol: 'NEWUSDT', contractType: 'LinearPerpetual', quoteCoin: 'USDT', status: 'Trading', launchTime: String(NOW - 3 * DAY) },
        { symbol: 'PREUSDT', contractType: 'LinearPerpetual', quoteCoin: 'USDT', status: 'PreLaunch', launchTime: String(NOW) },
        { symbol: 'ETHUSDT-26DEC', contractType: 'LinearFutures', quoteCoin: 'USDT', status: 'Trading', launchTime: String(NOW) }
    ], 'abc'));
    assert.deepEqual(p.items, [{ symbol: 'NEWUSDT', exchange: 'bybit', time: NOW - 3 * DAY }]);
    assert.equal(p.next, 'abc');
    assert.throws(() => L.parseBybit({ retCode: 10001, retMsg: 'bad' }), /bad/);
    assert.match(L.URLS.bybit('x y'), /cursor=x%20y$/);
});

test('merge: one row per coin with every exchange; recent and counts', () => {
    const items = [...L.parseBinance(bin), { symbol: 'NEWUSDT', exchange: 'bybit', time: NOW - 3 * DAY }, { symbol: 'SOONUSDT', exchange: 'bybit', time: NOW + DAY }];
    const m = L.merge(items);
    const nu = m.find(x => x.symbol === 'NEWUSDT');
    assert.equal(nu.time, NOW - 3 * DAY); assert.deepEqual(Object.keys(nu.on).sort(), ['binance', 'bybit']);
    const r = L.recent(m, 30, NOW);
    assert.deepEqual(r.map(x => [x.symbol, x.future]), [['SOONUSDT', true], ['NEWUSDT', false]]);
    assert.equal(L.recent(m, 30, NOW, 'binance')[0].at, NOW - 2 * 3600e3, 'для однієї біржі — її час');
    assert.deepEqual(L.counts(items, NOW), { binance: { d1: 1, d7: 1, d30: 1 }, bybit: { d1: 0, d7: 1, d30: 1 } });
});

test('byDay: 30 days ending today; future and older listings are not counted', () => {
    const items = [{ symbol: 'A', exchange: 'binance', time: NOW - 1000 }, { symbol: 'B', exchange: 'bybit', time: NOW - 29 * DAY }, { symbol: 'C', exchange: 'bybit', time: NOW + DAY }, { symbol: 'D', exchange: 'bybit', time: NOW - 31 * DAY }];
    const d = L.byDay(items, 30, NOW);
    assert.equal(d.length, 30);
    assert.equal(d[29].binance, 1); assert.equal(d[0].bybit, 1);
    assert.equal(d.reduce((s, x) => s + x.bybit + x.binance, 0), 2);
});

test('fresh: new since the last snapshot; empty snapshot only remembers', () => {
    const m = L.merge([{ symbol: 'A', exchange: 'binance', time: 1 }, { symbol: 'B', exchange: 'bybit', time: 2 }]);
    assert.deepEqual(L.fresh([], m), []);
    assert.deepEqual(L.fresh(['A'], m), ['B']);
});
