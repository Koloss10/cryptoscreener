// Секундні свічки з угод: node --test tests/seconds.test.js
const { test, mock, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const { addTrade, group, createSeconds, CAP } = require('../js/feeds/seconds.js');

const T0 = 1_800_000_000_000;
const x = (s, p, q = 1, buy = true) => ({ t: T0 + s * 1000, p, q, buy });
const build = list => list.reduce(addTrade, []);
afterEach(() => mock.timers.reset());
const flush = async () => { for (let i = 0; i < 20; i++) await Promise.resolve(); };

test('свічка збирається з угод: ціни, обсяг у $, ринкові покупки', () => {
    const [c] = build([x(0, 10, 2), x(0.4, 12, 1, false), x(0.9, 9, 1)]);
    assert.deepEqual(c, { time: T0, open: 10, high: 12, low: 9, close: 9, vol: 4, quote: 41, buy: 29 });
});

test('секунди без угод заповнюються рівними свічками, спізніла угода не змінює ціну закриття', () => {
    const list = build([x(0, 10), x(3, 11), x(1, 15)]);
    assert.deepEqual(list.map(c => [c.open, c.high, c.close, c.vol]), [[10, 10, 10, 1], [10, 15, 10, 1], [10, 10, 10, 0], [11, 11, 11, 1]]);
    assert.equal(build([x(5, 10), x(1, 99)]).length, 1, 'старіша за історію — ігнорується');
});

test('історія не довша за годину; після довгої тиші починається заново', () => {
    assert.equal(build([x(0, 1), x(CAP - 1, 2), x(CAP + 50, 3)]).length, CAP);
    assert.equal(build([x(0, 1), x(CAP + 1, 2)]).length, 1);
});

test('5s і 15s: межі кратні, неповна перша свічка відкидається', () => {
    const list = build(Array.from({ length: 13 }, (_, i) => x(i + 2, 10 + i)));
    const g = group(list, 5);
    assert.deepEqual(g.map(c => (c.time - T0) / 1000), [5, 10]);
    assert.deepEqual([g[0].open, g[0].high, g[0].low, g[0].close, g[0].vol], [13, 17, 13, 17, 5]);
    assert.equal(group(list, 1).length, 13); assert.equal(list.length, 13);
});

class WS { constructor(url) { this.url = url; WS.all.push(this); } close() { this.closed = true; } emit(a, s, p) { this.onmessage({ data: JSON.stringify({ data: { s: 'BTCUSDT', a, T: T0 + s * 1000, p: String(p), q: '1', m: false } }) }); } }
const agg = (from, n) => Array.from({ length: n }, (_, i) => ({ a: from + i, T: T0 + (from + i) * 10, p: '10', q: '1', m: false }));
function setup(reply) {
    WS.all = []; mock.timers.enable({ apis: ['setTimeout', 'Date'], now: T0 });
    const calls = [];
    const f = createSeconds({ WebSocketImpl: WS, fetchImpl: async url => { calls.push(url); const b = await reply(url, calls.length); if (b instanceof Error) throw b; return { ok: true, json: async () => b }; } });
    return { f, calls };
}

test('Binance: історія чотирма сторінками, угоди під час завантаження не губляться й не подвоюються', async () => {
    let open; const gate = new Promise(r => { open = r; });
    const { f, calls } = setup(async url => { await gate; const id = /fromId=(\d+)/.exec(url); return agg(id ? +id[1] : 5000, 1000); });
    f.watch('BTCUSDT', 'binance'); f.watch('BTCUSDT', 'binance');
    assert.equal(WS.all.length, 0); mock.timers.tick(400); assert.equal(WS.all.length, 1);
    const ws = WS.all[0]; ws.onopen(); ws.emit(5999, 59.99, 10); ws.emit(6000, 60, 20);
    assert.equal(f.candles('1s').length, 0); open(); await flush();
    assert.deepEqual(calls.map(u => (/fromId=(\d+)/.exec(u) || [])[1]), [undefined, '4000', '3000', '2000']);
    const c = f.candles('1s');
    assert.equal(c[0].time, T0 + 20e3); assert.equal(c.reduce((s, k) => s + k.vol, 0), 4001); assert.equal(c[c.length - 1].close, 20);
    ws.emit(6001, 61, 30); assert.equal(f.candles('1s').pop().close, 30);
    assert.ok(c.every(k => k.buy === k.quote), 'm = false — це ринкова покупка');
    f.watch('BTCUSDT', 'binance'); mock.timers.tick(400); assert.equal(WS.all.length, 1); assert.ok(!ws.closed, 'та сама монета — той самий потік');
    f.stop(); assert.ok(ws.closed); assert.equal(f.candles('1s').length, 0);
});

test('Binance: сторінка не прийшла — старіші відкидаються, щоб не було дірки', async () => {
    const { f } = setup(async url => { const id = +(/fromId=(\d+)/.exec(url) || [0, 5000])[1]; return id === 3000 ? new Error('HTTP 429') : agg(id, 1000); });
    f.watch('BTCUSDT', 'binance'); mock.timers.tick(400); WS.all[0].onopen(); await flush();
    assert.equal(f.candles('1s')[0].time, T0 + 40e3);
});

test('Binance: без історії графік іде з живих угод; обрив і тиша — нове зʼєднання', async () => {
    const { f } = setup(async () => new Error('HTTP 451'));
    f.watch('BTCUSDT', 'binance'); mock.timers.tick(400); WS.all[0].onopen(); await flush();
    assert.equal(f.info().status, 'nohistory'); WS.all[0].emit(1, 0, 10); assert.equal(f.candles('1s').length, 1);
    WS.all[0].onclose(); assert.equal(f.info().status, 'error'); mock.timers.tick(2000); assert.equal(WS.all.length, 2);
    WS.all[1].onopen(); await flush(); for (let i = 0; i < 9; i++) mock.timers.tick(10e3);
    assert.ok(WS.all[1].closed); assert.equal(WS.all.length, 3);
    f.watch('ETHUSDT', 'binance'); mock.timers.tick(400); assert.match(WS.all[3].url, /ethusdt@aggTrade$/); f.stop();
});

test('Bybit: опитування без сокета, угоди не подвоюються, після розриву — без дірки', async () => {
    const t = (id, s) => ({ execId: String(id), time: String(T0 + s * 1000), price: '10', size: '1', side: 'Buy' });
    const pages = [[t(2, 1), t(1, 0)], [t(3, 2), t(2, 1)], [t(9, 50), t(8, 49)]];
    const { f, calls } = setup(async (u, n) => ({ retCode: 0, result: { list: pages[n - 1] || pages[2] } }));
    const vol = () => f.candles('1s').reduce((s, c) => s + c.vol, 0);
    f.watch('BTCUSDT', 'bybit'); mock.timers.tick(400); await flush(); assert.equal(vol(), 2);
    mock.timers.tick(3000); await flush(); assert.equal(vol(), 3); assert.equal(f.candles('1s').length, 3);
    mock.timers.tick(3000); await flush(); assert.equal(f.candles('1s').length, 2);
    assert.equal(WS.all.length, 0); assert.match(calls[0], /recent-trade\?category=linear&symbol=BTCUSDT/);
    f.stop(); mock.timers.tick(9000); await flush(); assert.equal(calls.length, 3);
});
