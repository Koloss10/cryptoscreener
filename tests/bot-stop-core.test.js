const test = require('node:test');
const assert = require('node:assert/strict');
const K = require('../js/trade/bot-stop-core.js');
const { exitText } = require('../js/trade/bot-results-core.js');

const NOW = Date.parse('2026-12-25T12:00:00Z');
const T = [{ id: 1, symbol: 'BTCUSDT', side: 'long', status: 'open', strategy: 'dca', exchange: 'bybit' }, { id: 2, symbol: 'APTUSDT', side: 'short', status: 'opening', strategy: null, exchange: 'bybit' },
    { id: 3, symbol: 'SOLUSDT', side: 'long', status: 'closed', strategy: 'dca' }];
const ask = (min, t = T) => t.map(x => ({ ...x, close_req: new Date(NOW - min * 6e4).toISOString() }));

test('лише відкриті; стратегія окремо; помічник — без стратегії', () => {
    assert.deepEqual(K.rows(T, null).map(x => x.coin), ['BTC', 'APT']);
    assert.deepEqual(K.rows(T, null, 'dca').map(x => x.id), [1]);
    assert.equal(K.rows(T, null)[1].name, 'Торговий помічник');
});
test('прибуток: невідомий не стає нулем', () => {
    assert.equal(K.headline(K.rows(T, null)), 'Відкрито: 2 угоди, зараз прибуток невідомий.');
    assert.equal(K.headline(K.rows(T, { BTCUSDT: { pnl: -1.2 } })), 'Відкрито: 2 угоди, зараз −1,20 USDT (без 1, де прибуток невідомий).');
    assert.equal(K.headline(K.rows(T, { BTCUSDT: { pnl: -1.2 }, APTUSDT: { pnl: 3 } })), 'Відкрито: 2 угоди, зараз +1,80 USDT.');
    assert.equal(K.headline([]), 'Відкритих угод немає.');
});
test('закривається: щойно, затрималось, інша біржа', () => {
    assert.equal(K.closing(K.rows(T, null), NOW, 'bybit'), '');
    assert.match(K.closing(K.rows(ask(0), null), NOW, 'bybit'), /^Закривається: BTC, APT/);
    assert.match(K.closing(K.rows(ask(5), null), NOW, 'bybit'), /Ще не закрито: BTC, APT \(чекає 5 хв\)/);
    assert.match(K.closing(K.rows(ask(5), null), NOW, 'binance'), /поверніть цю біржу/);
});
test('причина в результатах', () => assert.equal(exitText({ status: 'closed', reason: 'manual' }), 'закрито вами'));
