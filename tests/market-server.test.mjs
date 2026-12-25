// Серверний збирач ринку (функція market) без Deno й мережі: node --test tests/market-server.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { runMarket, wallsStep, previousWalls, dueStyles, formStep, closedOnly, GAP_MS, WALL_KEEP_MS, START_DELAY_MS, REQUEST_GAP_MS } from '../supabase/functions/market/runner.mjs';

const require = createRequire(import.meta.url);
const D = require('../js/density/density.js'), B = require('../js/trade/bos-config.js'), F = require('../js/formations/formations.js');
const ROOT = path.join(path.dirname(new URL(import.meta.url).pathname), '..');
const MIN = 60000, T0 = Math.floor(1_800_000_000_000 / (15 * MIN)) * 15 * MIN;

const side = (from, step, wallAt, q = 10) => Array.from({ length: 40 }, (_, i) => [String(+(from + step * i).toFixed(2)), String(i === wallAt ? q * 300 : q)]);
const book = (wall = true) => ({ b: side(99.95, -0.05, wall ? 5 : -1), a: side(100.05, 0.05, -1), ts: 1 });
// n закритих хвилинних свічок до now; остання пробиває верх з обсягом, якщо breakout
function klines(now, tf, breakout) {
    const last = Math.floor(now / (tf * MIN)) * tf * MIN, out = [];
    for (let i = 0; i <= 129; i++) {
        const forming = i === 0, hit = breakout && i === 1;
        const [o, h, l, c, q] = hit ? [100, 101.1, 100, 101, 5000] : forming ? [101, 101, 101, 101, 1] : [100, 100.2, 99.8, 100, 1000];
        out.push([String(last - i * tf * MIN), o, h, l, c, q / c, q].map(String));
    }
    return out;
}

function world({ now = T0, breakout = true, bad = [] } = {}) {
    const db = { facts: {}, signals: new Map(), stats: 0, urls: [] };
    const w = { now, db, breakout, wall: true, bad, waited: 0, sleeps: [], coins: ['BTCUSDT', 'ETHUSDT', 'USDCPERP', 'NVDAUSDT', 'XAUUSDT', 'SPCXUSDT'] };
    w.deps = {
        Density: D, Formations: F, TRADFI: B.TRADFI, now: () => w.now + w.waited, sleep: async ms => { w.sleeps.push(ms); if (w.realClock) w.waited += ms; },
        getFact: async k => db.facts[k] ?? null, setFact: async (k, v) => { db.facts[k] = structuredClone(v); },
        openSignals: async (style, since) => [...db.signals.values()].filter(s => s.style === style && (s.status === 'open' || s.t >= since)).sort((a, b) => b.t - a.t),
        addSignals: async rows => { for (const r of rows) if (!db.signals.has(r.id)) db.signals.set(r.id, r); },
        closeSignals: async rows => { for (const r of rows) db.signals.set(r.id, r); },
        refreshStats: async () => { db.stats++; },
        fetchJson: async url => {
            db.urls.push(url);
            const u = new URL(url), s = u.searchParams.get('symbol');
            if (w.limitAfter !== undefined && db.urls.length > w.limitAfter) return { retCode: 10006, retMsg: 'Too many visits. Exceeded the API Rate Limit.' };
            if (s && w.bad.includes(s)) throw new Error('HTTP 500');
            if (u.pathname.endsWith('/tickers')) return { retCode: 0, result: { list: w.coins.map((symbol, i) => ({ symbol, lastPrice: '100', turnover24h: String(1440000 / (i + 1)), price24hPcnt: '0' })) } };
            if (u.pathname.endsWith('/orderbook')) return { retCode: 0, result: book(w.wall) };
            return { retCode: 0, result: { list: klines(w.now, +u.searchParams.get('interval'), w.breakout && s === 'BTCUSDT') } };
        }
    };
    return w;
}

test('запуск: плотності записані, вік заявки росте між запусками, лише публічні адреси Bybit', async () => {
    const w = world();
    const r = await runMarket(w.deps);
    assert.deepEqual(r.errors, []); assert.equal(r.coins, 2); assert.equal(r.walls, 2);
    const first = w.db.facts.dens.walls[0];
    assert.equal(first.side, 'bid'); assert.equal(first.price, 99.7); assert.equal(first.firstSeen, T0);
    assert.equal(first.usd, 299100); assert.ok(Math.abs(first.eatMin - 299) < 1, 'розʼїдання = розмір / обсяг за хвилину');
    w.now += MIN;
    await runMarket(w.deps);
    const next = w.db.facts.dens.walls[0];
    assert.equal(next.firstSeen, T0); assert.equal(next.seenAt, T0 + MIN); assert.equal(w.db.facts.dens.since, T0);
    for (const u of w.db.urls) assert.match(u, /^https:\/\/api\.bybit\.com\/v5\/market\/(tickers|orderbook|kline)\?/);
});

test('заявка зникла з книги — зникає; книга не відповіла — заявка живе ще 3 хв', async () => {
    const w = world();
    await runMarket(w.deps);
    w.now += MIN; w.bad = ['BTCUSDT'];
    const r = await runMarket(w.deps);
    assert.ok(r.errors.some(e => /BTCUSDT: HTTP 500/.test(e)));
    assert.equal(w.db.facts.dens.walls.length, 2);
    w.now = T0 + WALL_KEEP_MS + MIN;
    await runMarket(w.deps);
    assert.deepEqual(w.db.facts.dens.walls.map(x => x.symbol), ['ETHUSDT']);
    w.wall = false; w.bad = []; w.now += MIN;
    await runMarket(w.deps);
    assert.equal(w.db.facts.dens.walls.length, 0);
});

test('після перерви понад 10 хв вік заявок починається заново', () => {
    const saved = { at: T0, since: T0 - 1, walls: [{ symbol: 'A', side: 'bid', price: 1, firstSeen: T0 - 1 }] };
    assert.equal(previousWalls(saved, T0 + GAP_MS).walls.size, 1);
    const fresh = previousWalls(saved, T0 + GAP_MS + 1);
    assert.equal(fresh.walls.size, 0); assert.equal(fresh.since, T0 + GAP_MS + 1);
    assert.equal(previousWalls(null, 5).since, 5);
    assert.equal(previousWalls({ walls: [] , at: undefined }, 5).since, 5);
    assert.deepEqual(wallsStep(D, null, new Map(), [], T0).walls, []);
});

test('стилі: 1m щохвилини, 5m і 15m — лише після закриття своєї свічки, пропущену хвилину наздоганяють', () => {
    const slots = Object.fromEntries(Object.keys(F.STYLES).map(s => [s, Math.floor(T0 / (F.STYLES[s].tf * MIN))]));
    assert.deepEqual(dueStyles(F, null, T0), ['scalp', 'mid', 'long']);
    assert.deepEqual(dueStyles(F, slots, T0 + MIN), ['scalp']);
    assert.deepEqual(dueStyles(F, slots, T0 + 6 * MIN), ['scalp', 'mid']);
    assert.deepEqual(dueStyles(F, slots, T0 + 15 * MIN), ['scalp', 'mid', 'long']);
});

test('формація: сигнал на щойно закритій свічці, без повторів, результат рахується наступними запусками', async () => {
    const w = world({ now: T0 + 2 * MIN });
    w.db.facts.fslots = { mid: 1e12, long: 1e12 };           // лише 1m
    await runMarket(w.deps);
    const id = `BTCUSDT|breakout|long|${T0 + MIN}`, sig = w.db.signals.get(id);
    assert.ok(sig, [...w.db.signals.keys()].join()); assert.equal(sig.status, 'open'); assert.equal(sig.style, 'scalp');
    const count = w.db.signals.size;
    w.db.facts.fslots.scalp = 0;
    assert.equal((await runMarket(w.deps)).added, 0);
    assert.equal(w.db.signals.size, count, 'той самий сигнал не дублюється');
    // далі ціна стоїть на 100: стоп під рівнем 100,2 зачеплено
    w.now += MIN; w.breakout = false;
    await runMarket(w.deps);
    assert.equal(w.db.signals.get(id).status, 'loss'); assert.equal(w.db.signals.get(id).r, -1); assert.ok(w.db.signals.get(id).closed_t);
});

test('серверний і браузерний детектори однакові: ті самі свічки — той самий сигнал', () => {
    const now = T0 + 2 * MIN, raw = klines(now, 1, true).map(k => ({ time: +k[0], open: +k[1], high: +k[2], low: +k[3], close: +k[4], vol: +k[5], quote: +k[6] })).reverse();
    const page = F.detect('BTCUSDT', raw, { style: 'scalp', walls: [] });
    const server = formStep(F, 'scalp', [], new Map([['BTCUSDT', closedOnly(raw, 1, now)]]), ['BTCUSDT'], new Map(), now).added;
    assert.ok(page.length); assert.deepEqual(server, page);
    assert.deepEqual(formStep(F, 'scalp', [], new Map([['BTCUSDT', closedOnly(raw, 1, now)]]), ['BTCUSDT'], new Map(), now + 5 * MIN).added, [], 'старі свічки не аналізуються');
});

test('відкритий сигнал монети поза топом: свічки запитуються окремо; без свічок дуже довго — «невідомо»', async () => {
    const w = world({ now: T0 + 2 * MIN, breakout: false });
    const s = { id: 'x', symbol: 'OLDUSDT', type: 'bos', side: 'long', style: 'scalp', t: T0, entry: 100, stop: 99.9, take: 103, status: 'open', r: null };
    w.db.signals.set('x', s);
    await runMarket(w.deps);
    assert.ok(w.db.urls.some(u => /kline.*OLDUSDT/.test(u))); assert.equal(w.db.signals.get('x').status, 'loss');
    w.db.signals.set('x', s); w.bad = ['OLDUSDT']; w.now += MIN;
    await runMarket(w.deps);
    assert.equal(w.db.signals.get('x').status, 'open');
    w.now += 3 * 60 * MIN;
    await runMarket(w.deps);
    assert.equal(w.db.signals.get('x').status, 'unknown');
});

test('свічки не відповіли — стиль повториться наступного запуску; статистика оновлюється разом із 5m', async () => {
    const w = world({ bad: ['BTCUSDT', 'ETHUSDT'] });
    const r = await runMarket(w.deps);
    assert.deepEqual(r.styles, []); assert.equal(w.db.facts.fslots.mid, undefined); assert.equal(w.db.stats, 0);
    w.bad = []; w.now += MIN;
    assert.deepEqual((await runMarket(w.deps)).styles, ['scalp', 'mid', 'long']); assert.equal(w.db.stats, 1);
    w.now += MIN;
    assert.deepEqual((await runMarket(w.deps)).styles, ['scalp']); assert.equal(w.db.stats, 1);
});

test('торговий бот іде першим: пауза на старті й не частіше 10 запитів на секунду', async () => {
    const w = world(); w.realClock = true;
    const times = [], fetchJson = w.deps.fetchJson;
    await runMarket({ ...w.deps, fetchJson: async u => { times.push(w.deps.now()); return fetchJson(u); } });
    assert.equal(w.sleeps[0], START_DELAY_MS);
    assert.ok(times[0] >= T0 + START_DELAY_MS); assert.ok(times.length >= 9);
    assert.ok(times[times.length - 1] - times[0] >= (times.length - 1) * REQUEST_GAP_MS, 'запити розтягнуті в часі');
});

test('Bybit каже «забагато запитів» — решту запуску пропущено, старі плотності лишаються, стилі повторяться', async () => {
    const w = world();
    await runMarket(w.deps);
    const before = w.db.urls.length;
    w.now += 5 * MIN - 3 * MIN; w.limitAfter = before + 1;                  // список монет ще відповів, далі — ліміт
    const slots = structuredClone(w.db.facts.fslots), r = await runMarket(w.deps);
    assert.equal(r.limited, true);
    assert.ok(w.db.urls.length - before <= 4, 'після відмови нових запитів немає: ' + (w.db.urls.length - before));
    assert.equal(w.db.facts.dens.walls.length, 2); assert.equal(w.db.facts.fslots.scalp, slots.scalp);
});

test('функція market: копії модулів, доступ лише за секретом, браузер нічого не пише, розклад окремо', () => {
    const read = f => fs.readFileSync(path.join(ROOT, f), 'utf8');
    for (const [a, b] of [['js/density/density.js', 'density.js'], ['js/formations/formations.js', 'formations.js'], ['js/trade/bos-config.js', 'bos-config.js'], ['supabase/functions/alerts/market.mjs', 'market.mjs']]) assert.equal(read(a), read('supabase/functions/market/' + b), b);
    const idx = read('supabase/functions/market/index.ts'), sql = read('supabase/migrations/20261225080000_market.sql');
    assert.match(idx, /market_cron_ok/); assert.doesNotMatch(idx + read('supabase/functions/market/runner.mjs'), /api-demo|testnet|\/v5\/order\/|\/order\/create/i);
    for (const t of ['market_public', 'formation_signals']) {
        assert.match(sql, new RegExp(`alter table public\\.${t} enable row level security`));
        assert.match(sql, new RegExp(`grant select on public\\.${t} to anon, authenticated;`));
    }
    assert.doesNotMatch(sql, /grant [^;]*(insert|update|delete)[^;]* to [^;]*(anon|authenticated)/);
    assert.doesNotMatch(sql, /grant execute[^;]*(anon|authenticated)/);
    assert.match(read('supabase/migrations/20261225080100_market_schedule.sql'), /functions\/v1\/market[\s\S]*scope_market_cron/);
    assert.match(read('.github/workflows/deploy-function.yml'), /bot\|alerts\|market\)/);
});
