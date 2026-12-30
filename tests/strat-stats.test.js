// Підсумки угод кожної стратегії на Bybit Demo для карток вкладки «Бот» (js/trade/strat-stats.js)
const test = require('node:test');
const assert = require('node:assert/strict');
const St = require('../js/trade/strat-stats.js');

test('підсумки за стратегіями: закриті з результатом, частка в плюс, відкриті монети; без стратегії й невдалі входи не рахуються', () => {
    const rows = [
        { strategy: 'dca', status: 'closed', pnl: '1.5', symbol: 'ETHUSDT' },
        { strategy: 'dca', status: 'closed', pnl: -0.5, symbol: 'SOLUSDT' },
        { strategy: 'dca', status: 'open', pnl: null, symbol: 'BTCUSDT' },
        { strategy: 'lvlBounce', status: 'closed', pnl: null, symbol: 'ETHUSDT' },
        { strategy: 'lvlBounce', status: 'opening', symbol: 'DOGEUSDT' },
        { strategy: 'lvlBounce', status: 'failed', symbol: 'XUSDT' },
        { strategy: null, status: 'closed', pnl: 9, symbol: 'ETHUSDT' },
    ];
    const s = St.byStrategy(rows);
    assert.deepEqual(Object.keys(s).sort(), ['dca', 'lvlBounce']);
    assert.deepEqual(s.dca, { n: 2, wins: 1, pnl: 1, open: ['BTCUSDT'], unknown: 0, known: 2, fees: 0, noFee: 2, move: 0 });
    assert.deepEqual(s.lvlBounce, { n: 1, wins: 0, pnl: 0, open: ['DOGEUSDT'], unknown: 1, known: 0, fees: 0, noFee: 0, move: 0 });
    assert.deepEqual(St.byStrategy(null), {});
});

test('рядок для картки: знак і слова, без кольору зрозуміло', () => {
    assert.equal(St.line({ n: 2, wins: 1, pnl: 1, open: ['BTCUSDT'], unknown: 0 }), '2 угоди · 1 у плюс · +1,00 USDT · зараз відкрита: BTC');
    assert.equal(St.line({ n: 1, wins: 0, pnl: -0.456, open: [], unknown: 0 }), '1 угода · 0 у плюс · −0,46 USDT');
    assert.equal(St.line({ n: 5, wins: 3, pnl: 0, open: ['A1USDT', 'B2USDT'], unknown: 2 }), '5 угод · 3 у плюс · 0,00 USDT (2 без результату з біржі) · зараз відкриті: A1, B2');
    assert.equal(St.line({ n: 0, wins: 0, pnl: 0, open: [], unknown: 0 }), 'Угод ще не було.');
    assert.equal(St.sign({ pnl: 2 }), 'up'); assert.equal(St.sign({ pnl: -1 }), 'dn'); assert.equal(St.sign({ pnl: 0 }), '');
});

test('другий рядок картки: рух ціни й комісії окремо', () => {
    const s = St.byStrategy([{ strategy: 'denBreak', status: 'closed', side: 'long', pnl: -0.4, fee: 0.3 }, { strategy: 'denBreak', status: 'closed', side: 'long', pnl: 0.1, fee: 0.2 }]).denBreak;
    assert.equal(St.fees(s), 'Рух ціни +0,20 · комісії −0,50 USDT');
});
