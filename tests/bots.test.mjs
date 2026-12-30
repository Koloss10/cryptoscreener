// Кілька ботів на одному рахунку: черга, одна монета — один бот, спільні ліміти, ізоляція. Біржа й база підроблені: node --test tests/
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import { runAll } from '../supabase/functions/bot/runner.mjs';
import { queues, deadline, accountGate, refusal } from '../supabase/functions/bot/account.mjs';
const require = createRequire(import.meta.url);
const A = require('../js/trade/assist-core.js'), Metrics = require('../js/shell/metrics.js'), B = require('../js/trade/bos-core.js');
const BC = require('../js/trade/bos-config.js'), SC = require('../js/trade/strat-core.js'), X = require('../js/trade/scan-core.js');

const NOW = Date.UTC(2026, 11, 30, 12, 0, 0), iso = ms => new Date(ms).toISOString(), MIN = 60e3;
const kl = Array.from({ length: 130 }, (_, i) => { const c = 100 + i * 0.1; return [String(NOW - (129 - i) * MIN), String(c - 0.05), String(c + 0.2), String(c - 0.2), String(c), '10', String(i >= 125 ? 9000 : 1000)]; }).reverse();

// bots: [{ id, symbols, enabled, dep, strat }]; кожен вхід одразу стає позицією рахунку. База відмовляє так само, як справжня (one_coin, account full)
function world({ bots, trades = [], maxOpen = 3, loss = 3, now = NOW, fail = {}, tick = 0 }) {
    const db = { trades: trades.map((t, i) => ({ id: i + 1, exchange: 'bybit', side: 'long', status: 'open', notional: 100, qty: 1, lev: 3, entry: 112, sl: 100, tp: 130, link: 'cb' + String(i).padStart(20, '0'), created_at: iso(now - 6e5), opened_at: iso(now - 6e5), ...t })), status: {}, events: [], paused: [] };
    const seq = [];
    let pos = db.trades.filter(t => t.status === 'open' && !t.gone).map(t => ({ symbol: t.symbol, amt: 1 })), clock = now;
    const live = t => ['opening', 'open'].includes(t.status);
    const ex = { positions: async s => pos.filter(p => !s || p.symbol === s), byLink: async () => null, filt: async () => ({ tick: 0.01, step: 0.01, minQty: 0.01, minN: 5 }), tradingStop: async () => {}, limit: async () => ({}), cancel: async () => {}, closedPnl: async () => [] };
    const deps = {
        A, Metrics, B, BC, SC, X, now: () => clock, rand: n => crypto.getRandomValues(new Uint8Array(n)),
        fetchJson: async url => { clock += tick; return { retCode: 0, result: { list: url.includes('/kline') ? kl : [{ symbol: 'ETHUSDT', lastPrice: '112.9', price24hPcnt: '0.05', turnover24h: '9e8' }] } }; },
        listUsers: async () => bots.map(b => ({ user_id: b.user || 'u1', bot_id: b.id, name: b.name || 'Бот ' + b.id, max_open: maxOpen, loss_pct: loss,
            settings: { enabled: b.enabled !== false, exchange: 'bybit', symbols: b.symbols || ['ETHUSDT'], deposit: b.dep || 1000, riskPct: 1, dailyLossPct: 10, strat: b.strat || {} } })),
        accountState: async uid => { if (fail.account) throw new Error('db down'); return { open: db.trades.filter(live).map(t => ({ ...t })), today: db.trades.filter(t => t.status === 'closed') }; },
        secretsFor: async () => ({ key: 'k', secret: 's', status: 'active' }), makeExchange: () => ex,
        marketNotional: async (e, symbol) => { seq.push('in ' + symbol); pos = [...pos, { symbol, amt: 1 }]; return { qty: 1, price: 113, status: 'Filled' }; },
        closePosition: async (e, symbol) => { seq.push('close ' + symbol); pos = pos.filter(p => p.symbol !== symbol); return { price: 99, qty: 1 }; },
        updateTrade: async (id, p) => { Object.assign(db.trades.find(t => t.id === id), p); },
        lockUser: async u => { seq.push('lock ' + u); return true; }, unlockUser: async u => { seq.push('unlock ' + u); },
        forBot: ({ bot_id: id }) => {
            const mine = f => db.trades.filter(t => t.bot_id === id && f(t)).map(t => ({ ...t }));
            return {
                openTrades: async () => { if (fail.bot === id) throw new Error('збій бота'); return mine(live); }, stratTrades: async () => mine(t => t.strategy), recentTrades: async () => mine(() => true),
                closedToday: async () => mine(t => t.status === 'closed'), lastOpenAt: async () => null, closedSince: async () => [], pauseBot: async (u, n) => { db.paused.push(id); },
                insertTrade: async row => {
                    seq.push('row ' + id);
                    if (db.trades.some(t => live(t) && t.symbol === row.symbol)) throw new Error('duplicate key value violates unique constraint "bot_trades_one_coin"');
                    if (db.trades.filter(live).length >= maxOpen) throw new Error('bot account full');
                    const n = 100 + db.trades.length; db.trades.push({ id: n, bot_id: id, ...row, created_at: iso(clock) }); return n;
                },
                setStatus: async (u, n) => { db.status[id] = n; }, addEvents: async (u, l) => { db.events.push(...l.map(e => ({ ...e, bot: id }))); },
            };
        },
    };
    return { db, seq, deps, run: () => runAll(deps), orders: () => seq.filter(x => x.startsWith('in ')) };
}

test('черга: боти одного користувача разом, щохвилини починає інший', () => {
    const rows = [{ user_id: 'a', bot_id: 1 }, { user_id: 'b', bot_id: 9 }, { user_id: 'a', bot_id: 2 }, { user_id: 'a', bot_id: 3 }];
    const first = m => queues(rows, m * MIN).map(q => q.map(x => x.bot_id));
    assert.deepEqual(first(0), [[1, 2, 3], [9]]); assert.deepEqual(first(1), [[2, 3, 1], [9]]); assert.deepEqual(first(5), [[3, 1, 2], [9]]);
    assert.deepEqual(queues([], 0), []);
});

test('час пошуку: порівну між ботами, що ще чекають; невикористане дістається наступному', () => {
    assert.equal(deadline(0, 45, 3), 15); assert.equal(deadline(5, 45, 2), 25); assert.equal(deadline(10, 45, 1), 45); assert.equal(deadline(50, 45, 1), 50);
});

test('два боти бачать той самий сигнал: входить лише перший, другий пояснює, хто тримає монету', async () => {
    const w = world({ bots: [{ id: 1 }, { id: 2 }] });
    await w.run();
    assert.deepEqual(w.orders(), ['in ETHUSDT']); assert.equal(w.db.trades.length, 1); assert.equal(w.db.trades[0].bot_id, 1);
    assert.match(w.db.status[2], /ETHUSDT: сигнал пропущено — монету тримає «Бот 1»/);
    assert.ok(!w.seq.includes('row 2'), 'другий навіть не писав у базу');
});

test('наступної хвилини перший у черзі — інший бот', async () => {
    const w = world({ bots: [{ id: 1 }, { id: 2 }], now: NOW + 1000 * 60 });
    await w.run();
    assert.equal(w.db.trades[0].bot_id, 2);
});

test('різні монети: обидва боти входять, угоди записано кожному своїй', async () => {
    const w = world({ bots: [{ id: 1 }, { id: 2, symbols: ['SOLUSDT'] }] });
    await w.run();
    assert.deepEqual(w.db.trades.map(t => [t.bot_id, t.symbol, t.status]), [[1, 'ETHUSDT', 'open'], [2, 'SOLUSDT', 'open']]);
    assert.ok(w.db.events.some(e => e.bot === 2 && e.symbol === 'SOLUSDT') && !w.db.events.some(e => e.bot === 1 && e.symbol === 'SOLUSDT'));
});

test('спільний ліміт угод: останнє місце займає один бот, другий чекає', async () => {
    const w = world({ bots: [{ id: 1 }, { id: 2, symbols: ['SOLUSDT'] }], maxOpen: 1 });
    await w.run();
    assert.equal(w.orders().length, 1); assert.match(w.db.status[2], /Спільний ліміт: в усіх ботів разом відкрито 1 з 1/);
});

test('спільний збиток за добу: 3 % від найменшого депозиту серед увімкнених зупиняє входи всіх', async () => {
    const lost = pnl => [{ bot_id: 2, symbol: 'XRPUSDT', status: 'closed', pnl, closed_at: iso(NOW - 6e5) }];
    const bots = [{ id: 1, dep: 1000 }, { id: 2, dep: 500, symbols: ['SOLUSDT'] }, { id: 3, dep: 10, enabled: false }];
    const hit = world({ bots, trades: lost(-15) });
    await hit.run();
    assert.equal(hit.orders().length, 0); assert.match(hit.db.status[1], /Спільний ліміт збитку за добу досягнуто: 15.00 з 15.00/);
    const near = world({ bots, trades: lost(-14.9) });
    await near.run();
    assert.equal(near.orders().length, 2);
});

test('угоди рахунку не прочитано — нових входів немає, відкриті ведуться', async () => {
    const w = world({ bots: [{ id: 1 }, { id: 2 }], fail: { account: true }, trades: [{ bot_id: 2, symbol: 'SOLUSDT', sl: 999, tp: 9999 }] });
    await w.run();
    assert.equal(w.orders().length, 0); assert.deepEqual(w.seq.filter(x => x.startsWith('close')), ['close SOLUSDT']);
    assert.match(w.db.status[1], /Спільні ліміти не перевірено/);
});

test('спершу всі боти закривають своє, лише потім хтось входить; оренда одна', async () => {
    const w = world({ bots: [{ id: 1 }, { id: 2, symbols: ['ADAUSDT'] }], trades: [{ bot_id: 2, symbol: 'SOLUSDT', sl: 999, tp: 9999 }] });
    await w.run();
    assert.equal(w.seq[0], 'lock u1'); assert.equal(w.seq.at(-1), 'unlock u1'); assert.equal(w.seq.filter(x => x.startsWith('lock')).length, 1);
    assert.ok(w.seq.indexOf('close SOLUSDT') < w.seq.indexOf('in ETHUSDT'), w.seq.join());
});

test('чужої угоди бот не чіпає: ні закриття, ні «позиції немає»', async () => {
    const w = world({ bots: [{ id: 1, enabled: false }, { id: 2, enabled: false }], trades: [{ bot_id: 1, symbol: 'SOLUSDT', close_req: iso(NOW) }, { bot_id: 2, symbol: 'ADAUSDT', sl: 1, tp: 999 }] });
    await w.run();
    assert.deepEqual(w.db.trades.map(t => t.status), ['closed', 'open']); assert.deepEqual(w.seq.filter(x => x.startsWith('close')), ['close SOLUSDT']);
    assert.ok(w.db.events.every(e => e.bot === 1));
});

test('збій одного бота не зупиняє інших і записаний саме йому', async () => {
    const w = world({ bots: [{ id: 1 }, { id: 2 }], fail: { bot: 1 } });
    await w.run();
    assert.match(w.db.status[1], /збій бота/); assert.equal(w.db.trades[0].bot_id, 2); assert.ok(w.db.events.some(e => e.bot === 1 && e.kind === 'error'));
});

test('стратегії: монету іншого бота пропущено, сигнал записано з причиною', async () => {
    const live = { lvlBreak: { live: true, p: 'mid', syms: ['ETHUSDT'] } };
    const old = SC.liveState, seen = [];
    SC.liveState = () => ({ sig: { dir: 1, level: 112, stopPct: 1, rr: 2 }, natr: 0.5, watch: { k: 'text', t: 'x' } });
    try {
        const long = Array.from({ length: 300 }, (_, i) => [String(NOW - (299 - i) * MIN), '112', '112.4', '111.8', '112.2', '10', '1000']).reverse();
        const go = async trades => {
            const w = world({ bots: [{ id: 1, strat: live }, { id: 2, enabled: false }], trades });
            w.deps.fetchJson = async url => (url.includes('/kline') ? { retCode: 0, result: { list: long } } : { retCode: 0, result: { list: [{ symbol: 'ETHUSDT', lastPrice: '112.1', turnover24h: '9e8' }] } });
            const fb = w.deps.forBot; w.deps.forBot = u => ({ ...fb(u), saveSetups: async (uid, l) => { seen.push(...l.map(x => [u.bot_id, x.outcome, x.reason, x.note])); } });
            await w.run(); return w;
        };
        const free = await go([]);
        assert.equal(free.orders().length, 1, free.db.status[1]); assert.equal(seen.pop()[1], 'entered');
        const w = await go([{ bot_id: 2, symbol: 'ETHUSDT', sl: 1, tp: 999 }]);
        assert.equal(w.orders().length, 0); assert.deepEqual(seen.pop(), [1, 'skipped', 'other', 'монету тримає «Бот 2»']);
        // спільні місця зайняті іншим ботом: сигнал на вільній монеті теж пропущено, із причиною
        const full = await go(['BTCUSDT', 'SOLUSDT', 'XRPUSDT'].map(symbol => ({ bot_id: 2, symbol, sl: 1, tp: 999999 })));
        assert.equal(full.orders().length, 0); assert.deepEqual(seen.pop().slice(0, 3), [1, 'skipped', 'account']);
        // денний стоп усіх ботів: база його не перевіряє, тож тримає саме цей код (3 % від 1000 = 30)
        const lost = await go([{ bot_id: 2, symbol: 'BTCUSDT', status: 'closed', pnl: -31, sl: 1, tp: 999999, closed_at: iso(NOW - 6e5) }]);
        assert.equal(lost.orders().length, 0); assert.ok(!lost.seq.includes('row 1')); assert.deepEqual(seen.pop().slice(0, 3), [1, 'skipped', 'account']);
    } finally { SC.liveState = old; }
});

test('відмова бази перед ордером: ордера немає, причина зрозуміла', () => {
    assert.equal(refusal(new Error('bot stopped')).code, 'off'); assert.equal(refusal(new Error('bot account full')).code, 'account');
    assert.equal(refusal(new Error('duplicate key value violates unique constraint "bot_trades_one_coin"')).code, 'other');
    assert.equal(refusal(new Error('duplicate key value violates unique constraint "bot_trades_link_key"')), null); assert.equal(refusal(null), null);
});

test('база відмовила вже після перевірки (угода зʼявилась щойно): ордера немає', async () => {
    const w = world({ bots: [{ id: 1 }, { id: 2 }] });
    w.deps.accountState = async () => ({ open: [], today: [] });          // застарілі дані
    const ex = w.deps.makeExchange; w.deps.makeExchange = () => ({ ...ex(), positions: async () => [] });
    await w.run();
    assert.equal(w.orders().length, 1); assert.ok(w.seq.includes('row 2')); assert.match(w.db.status[2], /монету вже тримає інший бот/);
});

test('угода на іншій біржі монету не займає, але місце на рахунку рахується', () => {
    const u = { bot_id: 1, max_open: 2, loss_pct: 3 }, bots = [{ bot_id: 1, name: 'А', enabled: true, deposit: 1000 }, { bot_id: 2, name: 'Б', enabled: true, deposit: 1000 }];
    const g = accountGate(u, bots, { open: [{ bot_id: 2, symbol: 'ETHUSDT', exchange: 'binance' }], today: [] }, 'bybit');
    assert.equal(g.holder('ETHUSDT'), null); assert.equal(g.block, null);
    assert.equal(accountGate(u, bots, { open: [{ bot_id: 1, symbol: 'ETHUSDT' }], today: [] }, 'bybit').holder('ETHUSDT'), null, 'своя монета — не «інший бот»');
});

test('міграція: одна монета — один бот, 2FA, свої боти, копія вимкнена; index.ts читає й пише за номером бота', () => {
    const sql = fs.readFileSync(new URL('../supabase/migrations/20261230020000_bots.sql', import.meta.url), 'utf8');
    assert.match(sql, /create unique index bot_trades_one_coin on public\.bot_trades \(user_id, exchange, symbol\) where status in \('opening', 'open'\)/);
    assert.match(sql, /function private\.bot_mine[\s\S]*mfa_strict\(\)[\s\S]*bot_id = p_bot and user_id = uid and removed_at is null/);
    assert.match(sql, /select user_id, false, settings, btrim\(p_name\)/); assert.match(sql, /run_lock_until/);
    for (const f of ['save', 'resume', 'stop', 'copy', 'rename', 'remove', 'limits']) assert.match(sql, new RegExp(`revoke all on function public\\.bot_${f}\\([^)]*\\) from public, anon;`));
    const ts = fs.readFileSync(new URL('../supabase/functions/bot/index.ts', import.meta.url), 'utf8');
    const part = ts.slice(ts.indexOf('forBot:'), ts.indexOf('// Звіт CFTC'));
    assert.ok(!part.includes('.eq("user_id"'), 'читання одного бота — лише за його номером'); assert.equal((part.match(/bot_id: id }/g) || []).length, 4);
    assert.match(ts.slice(ts.indexOf('accountState:'), ts.indexOf('openedAfter:')), /\.eq\("user_id", uid\)/);
});
