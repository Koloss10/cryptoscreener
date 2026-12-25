// «Натовп і великі» (js/trade/crowd-core.js) і фільтри «Де шукати» за ними
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const C = require('../js/trade/crowd-core.js'), X = require('../js/trade/scan-core.js');
const NOW = 1798156800000, r = f => fs.readFileSync(path.join(__dirname, '..', f), 'utf8');
const pts = (n, f, k) => Array.from({ length: n }, (_, i) => ({ timestamp: String(NOW - i * 300e3), [k]: String(f(i)) }));
const by = (n, f) => ({ retCode: 0, result: { list: pts(n, f, 'buyRatio') } });

test('частка в Long зараз і зміна за 4 години; порядок точок не важливий', () => {
    assert.deepEqual(C.parseCrowd(by(49, i => (i === 48 ? 0.58 : 0.62)), NOW), { v: 62, d: 4 });
    assert.deepEqual(C.parseTop(pts(49, i => (i === 48 ? 0.7 : 0.66), 'longAccount').reverse(), NOW), { v: 66, d: -4 });
    assert.deepEqual(C.parseCrowd(by(10, () => 0.5), NOW), { v: 50, d: null }, 'історії на 4 год немає');
});
test('застарілі, порожні чи зламані дані → null', () => {
    assert.equal(C.parseCrowd(by(49, () => 0.6), NOW + 46 * 60e3), null);
    for (const j of [null, {}, { retCode: 1, result: { list: [] } }, by(3, () => 7), by(3, () => 'x')]) assert.equal(C.parseCrowd(j, NOW), null);
    for (const j of [null, [], { code: -1 }]) assert.equal(C.parseTop(j, NOW), null);
});
test('load: збій одного джерела не ламає друге; чужий символ — без запитів', async () => {
    const urls = [], f = await C.load(async u => { urls.push(u); if (u.includes('binance')) throw new Error('451'); return by(49, () => 0.6); }, 'ETHUSDT', NOW);
    assert.deepEqual(f, { crowd: { v: 60, d: 0 }, top: null }); assert.equal(urls.length, 2);
    await C.load(async u => { urls.push(u); }, 'ETH&x=1', NOW); assert.equal(urls.length, 2);
});
test('показники в бік угоди: шорт — дзеркально', () => {
    const f = { crowd: { v: 70, d: 3 }, top: { v: 45, d: 1 } };
    assert.deepEqual(C.sideMetrics(f, 1), { crowd: 70, crowd4h: 3, top: 45 }); assert.deepEqual(C.sideMetrics(f, -1), { crowd: 30, crowd4h: -3, top: 55 });
    assert.deepEqual(C.sideMetrics({ crowd: null, top: null }, 1), { crowd: null, crowd4h: null, top: null });
});
test('різні боки — лише коли обидва помітно відійшли від 50 %', () => {
    const a = (c, t) => C.apart({ crowd: c && { v: c }, top: t && { v: t } });
    assert.equal(a(65, 40), true); assert.equal(a(65, 60), false); assert.equal(a(65, 49), false); assert.equal(a(65, null), false);
});
test('монети: з останнього запуску бота, інакше з налаштувань; без повторів', () => {
    assert.deepEqual(C.coinsOf({ items: [{ sym: 'ETHUSDT' }, { sym: null }, { sym: 'ETHUSDT' }, { sym: 'BNBUSDT' }] }, ['BTCUSDT']), ['ETHUSDT', 'BNBUSDT']);
    assert.deepEqual(C.coinsOf(null, ['BTCUSDT', '<b>', 5]), ['BTCUSDT']); assert.deepEqual(C.coinsOf({ items: [{ sym: null }] }, undefined), []);
});
test('CFTC: найновіший звіт кожної монети, зміна чистої позиції', () => {
    const row = (code, date, o) => ({ cftc_contract_market_code: code, report_date_as_yyyy_mm_dd: date + 'T00:00:00.000', asset_mgr_positions_long: '3952', asset_mgr_positions_short: '2066',
        change_in_asset_mgr_long: '-598', change_in_asset_mgr_short: '453', ...o });
    const f = C.parseFunds([row('146021', '2026-12-21'), row('133741', '2026-12-16', { asset_mgr_positions_long: '1' }), row('133741', '2026-12-21'), row('999', '2026-12-21'), null]);
    assert.deepEqual(f.map(x => [x.coin, x.date]), [['BTC', '2026-12-21'], ['ETH', '2026-12-21']]);
    assert.deepEqual(f[0].g, [{ k: 'am', l: 3952, s: 2066, d: -1051 }]); assert.deepEqual(C.parseFunds({ error: 1 }), []);
    assert.match(C.FUND_URL, /in\(%27133741%27,%27146021%27\)/);
});
test('фільтр «Натовп у бік угоди до 70»: пропускає, відхиляє, без даних — відхиляє', () => {
    const s = X.normScan({ on: true, flt: [{ m: 'crowd', from: null, to: 70 }] });
    assert.equal(X.needs(s, 'crowd'), true); assert.equal(X.needs(s, 'candle'), false); assert.equal(X.needs(null, 'crowd'), false);
    assert.equal(X.failed(s, 'crowd', { crowd: 65 }), null); assert.match(X.failed(s, 'crowd', { crowd: 74.2 }), /Натовп у бік угоди: 74,2 % акаунтів \(треба до 70/);
    assert.match(X.failed(s, 'crowd', {}), /немає даних/); assert.equal(X.failed(s, 'candle', {}), null); assert.match(X.summary(s), /натовп у бік угоди до 70 % акаунтів/);
});
test('копія на сервері, порядок підключення', () => {
    assert.equal(r('js/trade/crowd-core.js'), r('supabase/functions/bot/crowd-core.js'));
    const h = r('index.html'); assert.ok(h.indexOf('js/trade/crowd-core.js') > 0 && h.indexOf('js/trade/crowd-core.js') < h.indexOf('js/trade/crowd.js'));
});
