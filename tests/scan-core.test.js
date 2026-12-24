// Тести «Де шукати» (js/trade/scan-core.js): node --test tests/
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const X = require('../js/trade/scan-core.js');

const tk = (symbol, o = {}) => ({ symbol, lastPrice: '100', turnover24h: '5e7', highPrice24h: '110', lowPrice24h: '90', price24hPcnt: '0.02', ...o });
function candles(n, f = () => ({})) {
    const c = { t: [], o: [], h: [], l: [], c: [], v: [] };
    for (let i = 0; i < n; i++) { const r = { o: 100, h: 100.1, l: 99.9, c: 100, v: 1000, t: 1000 + i, ...f(i) }; for (const k of Object.keys(c)) c[k].push(r[k]); }
    return c;
}

test('normScan: вимкнено, порожньо чи зіпсовано — null; зайве відкидається, числа в межах', () => {
    for (const x of [null, 1, {}, { on: 'true', mode: 'market' }, { on: true }, { on: true, flt: [{ m: 'natr', from: '', to: null }] }, { on: true, flt: [{ m: 'constructor', from: 1 }] }]) assert.equal(X.normScan(x), null, JSON.stringify(x));
    const s = X.normScan({ on: true, mode: 'market', junk: 1, flt: [{ m: 'pos24', from: -5, to: '150' }, { m: 'chg24', from: -3, to: null }, { m: 'zzz', from: 1 }],
        bl: ['doge', ' pepeusdt ', 'PEPEUSDT', 5], tf: false, days: 'wd', ses: ['sUs', 'x', 'sAs'], h: [22, '3'] });
    assert.deepEqual(s, { on: true, mode: 'market', flt: [{ m: 'pos24', from: 0, to: 100 }, { m: 'chg24', from: -3, to: null }], bl: ['PEPEUSDT'], tf: false, days: 'wd', ses: ['sAs', 'sUs'], h: [22, 3] });
    assert.deepEqual(X.normScan(s), s, 'повторна нормалізація нічого не змінює');
    assert.equal(X.normScan({ on: true, flt: Array(20).fill({ m: 'natr', from: 1 }) }).flt.length, X.MAX_FILTERS);
    for (const h of [[5, 5], [0, 24], [1.5, 3], [-1, 3], [1, 25], [1]]) assert.equal(X.normScan({ on: true, h }), null, JSON.stringify(h));
});

test('normScan для усереднення: усього ринку немає, фільтри й розклад лишаються', () => {
    assert.equal(X.normScan({ on: true, mode: 'market', bl: ['PEPEUSDT'] }, { market: false }), null);
    assert.deepEqual(X.normScan({ on: true, mode: 'market', days: 'we' }, { market: false }), { on: true, days: 'we' });
});

test('розклад за UTC: дні, сесії, свої години через північ', () => {
    const at = s => Date.parse(s + 'Z');
    assert.equal(X.schedOpen(null, at('2026-12-26T03:00')), true);
    assert.equal(X.schedOpen({ on: true, days: 'wd' }, at('2026-12-25T23:59')), true, "п'ятниця");
    assert.equal(X.schedOpen({ on: true, days: 'wd' }, at('2026-12-26T00:00')), false, 'субота');
    assert.equal(X.schedOpen({ on: true, days: 'we' }, at('2026-12-27T12:00')), true, 'неділя');
    assert.equal(X.schedOpen({ on: true, ses: ['sAs'] }, at('2026-12-23T08:59')), true);
    assert.equal(X.schedOpen({ on: true, ses: ['sAs'] }, at('2026-12-23T09:00')), false);
    const night = { on: true, h: [22, 3] };
    assert.deepEqual(['21:59', '22:00', '02:59', '03:00'].map(h => X.schedOpen(night, at('2026-12-23T' + h))), [false, true, true, false]);
});

test('показники тікера: місце в діапазоні, розмах, зміна; немає даних — null', () => {
    const m = X.tickMetrics(tk('AAUSDT', { lastPrice: '105' }), 1.5);
    assert.equal(m.vol24, 5e7); assert.equal(m.pos24, 75); assert.equal(m.chg24, 2); assert.equal(m.alts24, 1.5);
    assert.ok(Math.abs(m.rng24 - 22.2222) < 1e-3);
    assert.deepEqual(X.tickMetrics(undefined), { vol24: null, chg24: null, alts24: null, rng24: null, pos24: null });
});

test('рух альтів — медіана без BTC, TradFi і не-USDT', () => {
    const p = v => ({ price24hPcnt: String(v) });
    assert.equal(X.altsMove([tk('BTCUSDT', p(0.5)), tk('TSLAUSDT', p(0.5)), tk('AAPERP', p(0.5)), tk('AAUSDT', p(-0.01)), tk('BBUSDT', p(-0.02)), tk('CCUSDT', p(-0.5))]), -2);
    assert.equal(X.altsMove([]), null);
});

test('показники свічок: прискорення обсягу й волатильності, зміна за годину, тренд у бік угоди', () => {
    const c = candles(400, i => ({ ...(i >= 395 ? { v: 3000 } : {}), ...(i >= 385 ? { h: 100.2, l: 99.8 } : {}), ...(i === 399 ? { c: 102, h: 102 } : {}) }));
    const up = X.candleMetrics(c, 1), dn = X.candleMetrics(c, -1);
    assert.ok(Math.abs(up.volX - 3) < 1e-9);
    assert.ok(up.natrX > 2 && up.natrX < 3.2, String(up.natrX));
    assert.ok(Math.abs(up.chg1h - 2) < 1e-9);
    assert.ok(Math.abs(up.dir4h - 2) < 1e-9); assert.equal(dn.dir4h, -up.dir4h);
    assert.ok(up.natr > 0);
});

test('замало свічок або пропуск у часі — показник невідомий, а не вигаданий', () => {
    const few = X.candleMetrics(candles(30), 1);
    for (const k of ['volX', 'natrX', 'chg1h', 'dir4h', 'natr']) assert.equal(few[k], null, k);
    const gap = X.candleMetrics(candles(400, i => ({ t: 1000 + i + (i >= 380 ? 30 : 0) })), 1);
    for (const k of ['volX', 'natrX', 'chg1h', 'dir4h']) assert.equal(gap[k], null, k);
});

test('failed: межі включно, причина словами, немає даних — не пройдено', () => {
    const s = X.normScan({ on: true, flt: [{ m: 'natr', from: 0.8, to: 2 }, { m: 'vol24', from: 5e6 }] });
    assert.equal(X.failed(s, 'candle', { natr: 0.8 }), null); assert.equal(X.failed(s, 'candle', { natr: 2 }), null);
    assert.equal(X.failed(s, 'candle', { natr: 0.4 }), 'Волатильність (NATR): 0,4 % (треба від 0,8 до 2 %)');
    assert.match(X.failed(s, 'candle', { natr: null }), /немає даних/);
    assert.match(X.failed(s, 'candle', {}), /немає даних/);
    assert.equal(X.failed(s, 'tick', { vol24: 1e6 }), 'Обсяг за 24 год: 1 млн $ (треба від 5 млн $)');
    assert.equal(X.failed(null, 'tick', {}), null);
});

test('монети: без налаштувань — той самий список; фільтри тікера діють і на свої монети', () => {
    const list = ['AAUSDT', 'BBUSDT', 'NOPEUSDT'], ts = [tk('AAUSDT'), tk('BBUSDT', { turnover24h: '1e6' })];
    assert.equal(X.pickCoins(null, list, ts), list);
    assert.deepEqual(X.pickCoins(X.normScan({ on: true, flt: [{ m: 'vol24', from: 1e7 }] }), list, ts), ['AAUSDT'], 'монета без тікера теж не проходить');
    assert.deepEqual(X.pickCoins(X.normScan({ on: true, days: 'wd' }), list, ts), list);
});

test('весь ринок: без TradFi, чорного списку й не-USDT, найбільший розмах першим, не більше MARKET_MAX', () => {
    const ts = [tk('AAUSDT'), tk('BBUSDT', { highPrice24h: '200' }), tk('CCUSDT', { highPrice24h: '300' }), tk('TSLAUSDT', { highPrice24h: '900' }), tk('BTCPERP'), tk('BTCUSDT-26DEC26'), tk('DDUSDT', { lastPrice: '' })];
    assert.deepEqual(X.pickCoins({ on: true, mode: 'market' }, ['ZZUSDT'], ts), ['CCUSDT', 'BBUSDT', 'AAUSDT']);
    assert.deepEqual(X.pickCoins(X.normScan({ on: true, mode: 'market', bl: ['CCUSDT'], tf: false }), [], ts), ['TSLAUSDT', 'BBUSDT', 'AAUSDT']);
    const many = Array.from({ length: 60 }, (_, i) => tk(`C${i}USDT`));
    assert.equal(X.pickCoins({ on: true, mode: 'market' }, [], many).length, X.MARKET_MAX);
    const alts = X.normScan({ on: true, mode: 'market', flt: [{ m: 'alts24', from: 3 }] });
    assert.deepEqual(X.pickCoins(alts, [], ts), [], 'альти +2 % — менше за поріг, не входимо ніде');
});

test('summary: словами для картки', () => {
    assert.equal(X.summary(null), '');
    const s = X.summary(X.normScan({ on: true, mode: 'market', flt: [{ m: 'vol24', from: 5e6 }, { m: 'chg24', from: -3, to: 5 }], bl: ['PEPEUSDT'], days: 'wd', ses: ['sEu'], h: [18, 22] }));
    assert.equal(s, 'Де шукає: весь ринок Bybit; обсяг за 24 год від 5 млн $; зміна ціни за 24 год від −3 до 5 %; без PEPE; будні; Європа 07–16, 18–22 UTC');
});

test('копія для сервера побайтно однакова; порядок підключення на сайті й у функції', () => {
    const r = f => fs.readFileSync(path.join(__dirname, '..', f), 'utf8');
    assert.equal(r('js/trade/scan-core.js'), r('supabase/functions/bot/scan-core.js'));
    for (const [f, a, b, c] of [['index.html', 'js/trade/bos-core.js', 'js/trade/scan-core.js', 'js/trade/strat-core.js'],
        ['supabase/functions/bot/index.ts', 'import "./bos-config.js"', 'import "./scan-core.js"', 'import "./strat-core.js"']]) {
        const s = r(f);
        assert.ok(s.indexOf(a) > 0 && s.indexOf(a) < s.indexOf(b) && s.indexOf(b) < s.indexOf(c), f);
    }
});
