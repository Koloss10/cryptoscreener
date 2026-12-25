// «Опціони» (js/trade/options-core.js): розбір даних Deribit
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const O = require('../js/trade/options-core.js');
const NOW = Date.UTC(2026, 11, 25, 0, 30), H = 3600e3;
const row = (n, oi) => ({ instrument_name: n, open_interest: oi, estimated_delivery_price: 50000 });

test('назва опціону → мить згоряння (08:00 UTC) і бік', () => {
    assert.deepEqual(O.parseName('BTC-25DEC26-60000-C'), { at: Date.UTC(2026, 11, 25, 8), put: false });
    assert.deepEqual(O.parseName('ETH-1JAN27-1500-P'), { at: Date.UTC(2027, 0, 1, 8), put: true });
    for (const x of ['BTC-25XXX26-1-C', 'BTC-PERPETUAL', '', null]) assert.equal(O.parseName(x), null, String(x));
});
test('частки згорянь, найближче й найбільше, путів на 1 кол', () => {
    const b = O.parseBook({ result: [row('BTC-25DEC26-60000-C', 10), row('BTC-25DEC26-40000-P', 10), row('BTC-1JAN27-60000-C', 40), row('BTC-24SEP27-60000-C', 50), row('BTC-24SEP27-60000-P', 90),
        row('BTC-24DEC26-1000-P', 999), row('BTC-1JAN27-9-P', 0), null] }, NOW);
    assert.deepEqual(b.next, { at: Date.UTC(2026, 11, 25, 8), usd: 1e6, part: 0.1 });
    assert.deepEqual(b.big, { at: Date.UTC(2027, 0, 1, 8), usd: 2e6, part: 0.2 }, 'вересневе далі за 35 днів, грудневе 24.12 уже згоріло');
    assert.equal(b.pc, 1);
    for (const j of [null, {}, { result: [] }, { error: {} }]) assert.equal(O.parseBook(j, NOW), null);
});
test('попередження — лише про велике згоряння протягом 2 діб', () => {
    const b = (h, part) => ({ big: { at: NOW + h * H, part } });
    assert.equal(O.soon(b(8, 0.39), NOW), true); assert.equal(O.soon(b(49, 0.39), NOW), false); assert.equal(O.soon(b(8, 0.19), NOW), false);
    assert.equal(O.soon(b(-1, 0.39), NOW), false, 'уже згоріло'); assert.equal(O.soon(null, NOW), false);
});
test('DVOL: зараз, зміна за добу, рух за добу; застаріле → null', () => {
    const j = { result: { data: Array.from({ length: 25 }, (_, i) => [NOW - (24 - i) * H, 0, 0, 0, i === 0 ? 64 : 63]) } }, v = O.parseVol(j, NOW);
    assert.equal(v.v, 63); assert.equal(v.d, -1); assert.equal(v.day.toFixed(2), '3.30');
    assert.equal(O.parseVol({ result: { data: [[NOW, 0, 0, 0, 63]] } }, NOW).d, null);
    assert.equal(O.parseVol(j, NOW + 7 * H), null); assert.equal(O.parseVol({}, NOW), null);
});
test('load: збій одного джерела не ламає друге', async () => {
    const f = await O.load(async u => { if (u.includes('volatility')) throw new Error('x'); return { result: [row('BTC-1JAN27-1-C', 1)] }; }, 'BTC', NOW);
    assert.equal(f.vol, null); assert.equal(f.book.pc, 0);
});
test('сторінка: адресу Deribit дозволено, порядок підключення; бот опціонів не читає', () => {
    const r = f => fs.readFileSync(path.join(__dirname, '..', f), 'utf8'), h = r('index.html');
    assert.match(h, /connect-src[^;]* https:\/\/www\.deribit\.com[ ;]/); assert.ok(h.indexOf('js/trade/options-core.js') < h.indexOf('js/trade/options.js') && h.indexOf('js/trade/options-core.js') > 0);
    const d = path.join(__dirname, '../supabase/functions/bot'); for (const f of fs.readdirSync(d)) assert.doesNotMatch(fs.readFileSync(path.join(d, f), 'utf8'), /deribit|OptionsCore/i, f);
});
