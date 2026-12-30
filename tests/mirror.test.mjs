// Копія угод на другий демо-рахунок і ручні угоди: node --test tests/mirror.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { runMirror, runAccount, manualFills, targetQty } from '../supabase/functions/mirror/runner.mjs';

const NOW = Date.UTC(2026, 11, 30, 10, 1), MIN = 60e3, iso = t => new Date(t).toISOString();
const F = { step: 0.1, minQty: 0.1, minN: 5, tick: 0.01 };

function world() {
    const w = { now: NOW, main: [], copy: [], orders: [], stops: [], trades: [], sources: [], fail: {}, saved: [], fills: [], ids: ['1', '2'], withdraw: false, locked: false,
        acc: { user_id: 'u', status: 'ok', enabled: true, enabled_at: iso(NOW - 60 * MIN), share: 1 } };
    const ex = (name, list) => ({
        accountId: async () => w.ids[name === 'main' ? 0 : 1], check: async () => ({ canTrade: true, withdraw: w.withdraw }),
        positions: async () => { if (w.fail[name]) throw w.fail[name]; return structuredClone(w[list]); }, filt: async () => F, leverage: async () => {},
        byLink: async (s, link) => w.orders.find(o => o.link === link && o.done) || null, executions: async () => w.execs || [],
        market: async (symbol, side, qty, reduce, link) => { assert.equal(name, 'copy', 'на основному рахунку копія не торгує'); if (w.fail.order) throw w.fail.order; w.orders.push({ symbol, side, qty, reduce, link }); return { qty, price: 100 }; },
        tradingStop: async (symbol, s) => { assert.equal(name, 'copy'); if (w.fail.stop) throw w.fail.stop; w.stops.push({ symbol, ...s }); },
        closedRange: async () => w.closed || []
    });
    w.deps = {
        now: () => w.now, sleep: async () => {}, accounts: async () => [w.acc], lock: async () => !w.locked, saveAccount: async (u, p) => { w.saved.push(p); },
        mainExchange: async () => ex('main', 'main'), copyExchange: async () => ex('copy', 'copy'),
        openCopies: async () => structuredClone(w.trades.filter(t => ['opening', 'open'].includes(t.status))), sources: async () => structuredClone(w.sources),
        copiedIds: async () => w.trades.map(t => t.source_id),
        insertCopy: async row => { if (w.trades.some(t => t.source_id === row.source_id)) return null; w.trades.push({ id: w.trades.length + 1, created_at: iso(w.now), ...row }); return w.trades.length; },
        updateCopy: async (id, p) => { Object.assign(w.trades.find(t => t.id === id), p); },
        unsettledCopies: async () => w.trades.filter(t => t.status === 'closed' && t.pnl === undefined), traders: async () => ['u'], fillsUpto: async () => null, setFillsUpto: async (u, t) => { w.upto = t; },
        botTrades: async () => w.sources, saveFills: async rows => { w.fills.push(...rows); }
    };
    return w;
}
const src = (o = {}) => ({ id: 7, exchange: 'bybit', symbol: 'BTCUSDT', side: 'long', status: 'open', lev: 3, qty: 1, plan: {}, opened_at: iso(NOW - MIN), created_at: iso(NOW - MIN), closed_at: null, ...o });
const pos = (o = {}) => ({ symbol: 'BTCUSDT', amt: 1, entry: 100, mark: 100, sl: 99, tp: 102, ...o });

test('нова угода бота: такий самий бік, частка розміру, стоп і тейк; другий запуск не дублює', async () => {
    const w = world(); w.acc.share = 0.5; w.sources = [src()]; w.main = [pos()];
    await runAccount(w.acc, w.deps);
    assert.deepEqual(w.orders, [{ symbol: 'BTCUSDT', side: 'BUY', qty: 0.5, reduce: false, link: 'mm7' }]); assert.deepEqual(w.stops, [{ symbol: 'BTCUSDT', tp: 102, sl: 99 }]);
    assert.equal(w.trades[0].status, 'open');
    w.copy = [pos({ amt: 0.5 })]; w.now += MIN; await runAccount(w.acc, w.deps);
    assert.equal(w.orders.length, 1); assert.equal(w.stops.length, 1);
});

test('не копіює: вимкнено, угода відкрита до ввімкнення, стара, інша біржа, монета вже зайнята, замала сума', async () => {
    for (const f of [w => { w.acc.enabled = false; }, w => { w.acc.enabled_at = iso(NOW); }, w => { w.sources = [src({ opened_at: iso(NOW - 10 * MIN) })]; }, w => { w.sources = [src({ exchange: 'binance' })]; }, w => { w.main = []; },
        w => { w.copy = [pos({ amt: -1 })]; }, w => { w.main = [pos({ amt: 0.05 })]; }, w => { w.acc.status = 'invalid'; }]) {
        const w = world(); w.sources = [src()]; w.main = [pos()]; f(w);
        await runAccount(w.acc, w.deps);
        assert.equal(w.orders.length, 0, f.toString());
    }
});

const opened = () => { const w = world(); w.sources = [src({ opened_at: iso(NOW - 30 * MIN) })]; w.main = [pos()]; w.copy = [pos()];
    w.trades = [{ id: 1, source_id: 7, symbol: 'BTCUSDT', side: 'long', status: 'open', link: 'mm7', qty: 1, created_at: iso(NOW - 29 * MIN), opened_at: iso(NOW - 29 * MIN) }]; return w; };

test('частковий тейк, докупівля і перенесений стоп повторюються', async () => {
    const w = opened(); w.main = [pos({ amt: 0.5, sl: 100.1 })];
    await runAccount(w.acc, w.deps);
    assert.deepEqual([w.orders[0].side, w.orders[0].qty, w.orders[0].reduce], ['SELL', 0.5, true]); assert.equal(w.stops[0].sl, 100.1);
    const d = opened(); d.sources[0].plan = { tpQty: 2 }; d.main = [pos({ amt: 2 })];
    await runAccount(d.acc, d.deps);
    assert.deepEqual([d.orders[0].side, d.orders[0].qty, d.orders[0].reduce], ['BUY', 1, false]);
    assert.equal(targetQty(src(), pos({ amt: 5 }), 1), 1, 'ручну докупівлю на основному не копіює');
    const z = opened(); z.main = [pos({ sl: 0 })]; await runAccount(z.acc, z.deps);
    assert.equal(z.stops.length, 0, 'стоп копії не знімається');
});

test('бот закрив — копія закривається, навіть коли копіювання вимкнено; результат із біржі', async () => {
    const w = opened(); w.acc.enabled = false; w.sources[0].status = 'closed'; w.main = [];
    w.closed = [{ t: NOW, pnl: 1.5, q: 1, px: 101.5, fee: 0.1 }];
    await runAccount(w.acc, w.deps);
    assert.deepEqual([w.orders[0].side, w.orders[0].qty, w.orders[0].reduce], ['SELL', 1, true]);
    assert.equal(w.trades[0].status, 'closed'); assert.equal(w.trades[0].pnl, 1.5);
});

test('основний рахунок не відповів — копію не чіпаємо', async () => {
    const w = opened(); w.fail.main = new Error('мережа');
    const r = await runMirror(w.deps);
    assert.equal(w.orders.length, 0); assert.equal(r.errors, 1); assert.match(w.saved[0].note, /мережа/); assert.equal(w.saved[0].enabled, undefined);
});

test('стоп не поставився — копію закрито; біржа відхилила ордер — позначено', async () => {
    const w = world(); w.sources = [src()]; w.main = [pos()]; w.fail.stop = Object.assign(new Error('bad stop'), { expose: true });
    await runAccount(w.acc, w.deps);
    assert.equal(w.orders.length, 2); assert.equal(w.orders[1].reduce, true); assert.equal(w.trades[0].status, 'closed');
    const q = world(); q.sources = [src()]; q.main = [pos()]; q.fail.order = Object.assign(new Error('no money'), { expose: true });
    await runAccount(q.acc, q.deps); assert.equal(q.trades[0].status, 'failed');
    // обрив мережі після надсилання: наступний запуск знаходить позицію й не відкриває вдруге
    const n = world(); n.sources = [src()]; n.main = [pos()]; n.fail.order = new Error('timeout');
    await runAccount(n.acc, n.deps); assert.equal(n.trades[0].status, 'opening');
    n.fail = {}; n.copy = [pos()]; n.now += MIN; await runAccount(n.acc, n.deps);
    assert.equal(n.trades[0].status, 'open'); assert.equal(n.orders.length, 0);
});

test('ключ: той самий рахунок, право виведення — відхилено; відкликаний ключ вимикає копію; зайнятий замок — пропуск', async () => {
    const w = world(); w.acc.status = 'pending'; assert.equal((await runAccount(w.acc, w.deps)).status, 'ok');
    w.ids = ['1', '1']; assert.equal((await runAccount(w.acc, w.deps)).status, 'rejected');
    w.ids = ['1', '2']; w.withdraw = true; assert.equal((await runAccount(w.acc, w.deps)).status, 'rejected');
    const k = opened(); k.fail.copy = Object.assign(new Error('key'), { invalid: true }); await runMirror(k.deps);
    assert.deepEqual([k.saved[0].status, k.saved[0].enabled], ['invalid', false]);
    const l = opened(); l.locked = true; await runMirror(l.deps); assert.equal(l.saved.length, 0);
});

test('ручні угоди: часткові виконання складаються, ордери бота відкидаються, раз на 5 хв', async () => {
    const e = o => ({ id: 'a', symbol: 'ETHUSDT', side: 'buy', price: 100, qty: 1, closed: 0, type: 'Trade', t: NOW - 5 * MIN, ...o });
    const list = [e(), e({ price: 102, t: NOW - 4 * MIN }), e({ id: 'b', symbol: 'BTCUSDT', t: NOW - 30e3 }), e({ id: 'c', type: 'Funding' }), e({ id: 'd', side: 'sell', closed: 2, qty: 2 })];
    const r = manualFills(list, [src()]);
    assert.deepEqual(r.map(x => [x.id, x.qty, x.price, x.closing]), [['a', 2, 101, false], ['d', 2, 100, true]]);
    const w = world(); w.acc.enabled = false; w.execs = list; w.sources = [src()]; w.now = NOW - MIN; await runMirror(w.deps); assert.equal(w.fills.length, 2); assert.ok(w.upto);
    w.now = NOW; w.fills = []; await runMirror(w.deps); assert.equal(w.fills.length, 0);
});

test('функція mirror: ті самі адреси й копії модулів, лише демо, вимкнено за замовчуванням, 2FA', () => {
    const read = f => fs.readFileSync(new URL('../' + f, import.meta.url), 'utf8');
    for (const f of ['exchanges.ts', 'sign.js', 'settle.mjs']) assert.equal(read('supabase/functions/mirror/' + f), read('supabase/functions/bot/' + f), f);
    const sql = read('supabase/migrations/20261230120000_mirror.sql'), idx = read('supabase/functions/mirror/index.ts');
    assert.match(idx, /mirror_cron_ok/); assert.doesNotMatch(idx + read('supabase/functions/mirror/api.mjs') + read('supabase/functions/mirror/runner.mjs'), /https:\/\/(?!koloss)/);
    assert.match(sql, /enabled boolean not null default false/);
    for (const t of ['mirror_accounts', 'mirror_trades', 'manual_fills', 'manual_fills_state']) assert.match(sql, new RegExp(`alter table public\\.${t} enable row level security`));
    for (const f of ['mirror_save_key', 'mirror_set', 'mirror_delete']) assert.match(sql.split(`function public.${f}(`)[1].split('end $$')[0], /private\.mfa_strict\(\)/);
    assert.doesNotMatch(sql, /grant [^;.]*\b(insert|update|delete)\b[^;.]* on [^;]*authenticated/);
});
