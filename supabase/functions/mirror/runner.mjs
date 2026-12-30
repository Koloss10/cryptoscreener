// Копія угод бота на другий демо-рахунок Bybit і ручні угоди демо-рахунку для графіка. Без Deno й бази: усе через deps.
// Правила: нова угода бота (не старша за FRESH_MS і відкрита після ввімкнення) → така сама на другому рахунку, розмір × share;
// далі щохвилини розмір, стоп і тейк підтягуються за позицією основного рахунку; бот закрив — копія закривається.
// Не прочитали основний рахунок — нічого не робимо. Копію «Вимкнено» — нових немає, відкриті ведуться до кінця.
// Тести: tests/mirror.test.mjs.
import { floorStep } from './sign.js';
import { needQty, resultOf, KEEP_MS, TAIL_MS, PARTIAL_MS } from './settle.mjs';

export const START_DELAY_MS = 20000;        // спершу відпрацьовує бот
export const FRESH_MS = 4 * 60e3;           // старішу угоду вже не копіюємо: ціна інша
export const SETTLE_LAG_MS = 90e3;          // щойно відкрита позиція могла ще не зʼявитись у списку
export const OPENING_MS = 3 * 60e3;
export const FILLS_EVERY_MIN = 5;
const MIN = 60e3, DAY = 864e5, FILLS_OVERLAP_MS = 10 * MIN, BOT_PAD_MS = 2 * MIN;
const short = e => String((e && e.message) || e || 'помилка').slice(0, 140);
const ms = v => (v ? Date.parse(v) : NaN);
const iso = t => new Date(t).toISOString();
const near = (a, b) => Math.abs((a || 0) - (b || 0)) <= 1e-4 * Math.max(a || 0, b || 0);
const dirOf = t => (t.side === 'long' ? 1 : -1);
const posOf = (list, t) => list.find(p => p.symbol === t.symbol && p.amt * dirOf(t) > 0) || null;

// Скільки має бути на другому рахунку: частка позиції основного, але не більше, ніж угода бота (ручні докупівлі не копіюються)
export function targetQty(src, main, share) {
    const need = needQty(src), size = Math.abs(main.amt);
    return (need > 0 ? Math.min(size, need) : size) * share;
}

async function checkKey(acc, x) {
    const a = await x.copy.check();
    if (a.withdraw) return { status: 'rejected', note: 'Ключ із правом виведення відхилено. Створіть новий лише з правом торгівлі.' };
    if (!a.canTrade) return { status: 'rejected', note: 'Ключ лише для читання: потрібне право торгівлі.' };
    const [one, two] = [await x.main.accountId(), await x.copy.accountId()];
    if (one && one === two) return { status: 'rejected', note: 'Це той самий рахунок, на якому торгує бот. Потрібен другий демо-рахунок.' };
    return { status: 'ok', note: 'Ключ перевірено.' };
}

const closeSide = t => (t.side === 'long' ? 'SELL' : 'BUY');
async function closeCopy(x, t, pos, nowMs, deps, note) {
    await x.copy.market(t.symbol, closeSide(t), Math.abs(pos.amt), true, `${t.link}x${Math.floor(nowMs / MIN) % 100000}`);
    await deps.updateCopy(t.id, { status: 'closed', closed_at: iso(nowMs), note });
}

// Стоп і тейк — як на основному рахунку
async function syncStops(x, t, main, pos) {
    const sl = main.sl || pos.sl || 0;                       // стоп на основному на мить зник — на копії лишається попередній
    if (near(sl, pos.sl) && near(main.tp, pos.tp)) return;
    await x.copy.tradingStop(t.symbol, { tp: main.tp || 0, sl });
}

async function stepCopy(acc, x, t, src, mains, copies, nowMs, deps) {
    let pos = posOf(copies, t);
    if (t.status === 'opening') {
        const f = pos ? null : await x.copy.byLink(t.symbol, t.link);
        if (!pos && !f && nowMs - ms(t.created_at) < OPENING_MS) return;
        if (!pos && !(f && f.qty > 0 && f.status === 'Filled')) { await deps.updateCopy(t.id, { status: 'failed', note: 'Біржа не виконала ордер копії.' }); return; }
        const upd = { status: 'open', qty: pos ? Math.abs(pos.amt) : f.qty, entry: (pos ? pos.entry : f.price) || null, opened_at: t.created_at };
        await deps.updateCopy(t.id, upd); t = { ...t, ...upd };
    }
    if (!pos) {
        if (nowMs - ms(t.opened_at) < SETTLE_LAG_MS) return;
        await deps.updateCopy(t.id, { status: 'closed', closed_at: iso(nowMs), note: 'Закрито біржею: стоп або тейк.' });
        return;
    }
    const main = src && src.status === 'open' ? posOf(mains, t) : null;
    if (!main) {
        if (src && src.status === 'open' && nowMs - ms(src.opened_at) < SETTLE_LAG_MS) return;
        await closeCopy(x, t, pos, nowMs, deps, 'Бот закрив угоду — копію закрито.');
        return;
    }
    const F = await x.copy.filt(t.symbol), have = Math.abs(pos.amt), want = floorStep(targetQty(src, main, acc.share), F.step), diff = floorStep(Math.abs(want - have), F.step);
    const link = `${t.link}a${Math.floor(nowMs / MIN) % 100000}`;
    if (diff >= F.minQty && want > 0) {
        if (want < have) await x.copy.market(t.symbol, closeSide(t), diff, true, link);
        else if (diff * pos.mark >= F.minN) await x.copy.market(t.symbol, t.side === 'long' ? 'BUY' : 'SELL', diff, false, link);
        await deps.updateCopy(t.id, { qty: want });
    }
    await syncStops(x, t, main, pos);
}

async function openCopy(acc, x, src, main, busy, nowMs, deps) {
    const row = { user_id: acc.user_id, source_id: src.id, symbol: src.symbol, side: src.side, link: `mm${src.id}` };
    const skip = note => deps.insertCopy({ ...row, status: 'skipped', note });
    if (busy) return skip('На другому рахунку вже є позиція на цій монеті.');
    const F = await x.copy.filt(src.symbol), qty = F ? floorStep(targetQty(src, main, acc.share), F.step) : 0;
    if (!F || !(qty >= F.minQty) || qty * main.mark < F.minN) return skip('Сума копії менша за мінімум біржі.');
    const id = await deps.insertCopy({ ...row, status: 'opening', qty });
    if (!id) return null;                                    // копія цієї угоди вже є
    let f;
    try {
        if (src.lev > 0) await x.copy.leverage(src.symbol, src.lev);
        f = await x.copy.market(src.symbol, src.side === 'long' ? 'BUY' : 'SELL', qty, false, row.link);
    } catch (e) {
        if (!e || !e.expose) throw e;                         // мережа: чи виконано ордер, зʼясує наступний запуск
        await deps.updateCopy(id, { status: 'failed', note: 'Біржа відхилила: ' + short(e) });
        return null;
    }
    await deps.updateCopy(id, { status: 'open', qty: f.qty, entry: f.price || main.mark, opened_at: iso(nowMs) });
    if (main.sl || main.tp) {
        try { await x.copy.tradingStop(src.symbol, { tp: main.tp || 0, sl: main.sl || 0 }); }
        catch (e) {                                           // без стопу копію не лишаємо
            await x.copy.market(src.symbol, closeSide(row), f.qty, true, `${row.link}s`);
            await deps.updateCopy(id, { status: 'closed', closed_at: iso(nowMs), note: 'Стоп не поставлено, копію закрито: ' + short(e) });
        }
    }
    return id;
}

async function settleCopies(uid, x, deps, nowMs) {
    for (const t of await deps.unsettledCopies(uid, iso(nowMs - KEEP_MS))) {
        const from = ms(t.opened_at || t.created_at), to = ms(t.closed_at) + TAIL_MS;
        const r = resultOf(await x.copy.closedRange(t.symbol, from, Math.min(to, nowMs + MIN)), { from, to, qty: +t.qty || 0 });
        if (r && (r.full || nowMs - ms(t.closed_at) > PARTIAL_MS)) await deps.updateCopy(t.id, { pnl: r.pnl, exit: r.exit, fee: r.fee });
    }
}

export async function runAccount(acc, deps) {
    const nowMs = deps.now(), uid = acc.user_id, x = { main: await deps.mainExchange(uid), copy: await deps.copyExchange(uid) };
    if (!x.main || !x.copy) return { note: 'Немає ключа основного рахунку Bybit Demo (вкладка «Торгівля»).' };
    if (acc.status === 'pending') return checkKey(acc, x);
    const open = await deps.openCopies(uid);
    if (acc.status !== 'ok' && !open.length) return {};
    const errors = [];
    if (open.length || acc.enabled) {
        const [mains, copies, sources] = [await x.main.positions(), await x.copy.positions(), await deps.sources(uid, open.map(t => t.source_id))];
        for (const t of open) {
            try { await stepCopy(acc, x, t, sources.find(s => s.id === t.source_id), mains, copies, nowMs, deps); }
            catch (e) { errors.push(`${t.symbol}: ${short(e)}`); }
        }
        const known = new Set(await deps.copiedIds(uid, sources.map(s => s.id)));
        for (const s of acc.enabled && acc.status === 'ok' ? sources : []) {
            const at = ms(s.opened_at), main = posOf(mains, s);
            if (s.status !== 'open' || s.exchange !== 'bybit' || known.has(s.id) || !main || !(at > ms(acc.enabled_at)) || nowMs - at > FRESH_MS) continue;
            const busy = copies.some(p => p.symbol === s.symbol) || open.some(t => t.symbol === s.symbol);
            try { await openCopy(acc, x, s, main, busy, nowMs, deps); } catch (e) { errors.push(`${s.symbol}: ${short(e)}`); }
        }
    }
    try { await settleCopies(uid, x, deps, nowMs); } catch (e) { errors.push('результати: ' + short(e)); }
    return { note: errors.length ? 'Помилка: ' + errors.slice(0, 3).join('; ') : acc.enabled ? 'Копіює угоди бота.' : 'Вимкнено.' };
}

// ---------- ручні угоди ----------
// Виконання → ордери демо-рахунку поза ботом Scope: ручні й ботів Okavo Pilot (торгують на тому самому рахунку). Ордери бота Scope (угода бота на цій монеті в той самий час) відкидаються
export function manualFills(execs, trades) {
    const by = new Map();
    for (const e of execs) {
        if (e.type !== 'Trade' || !(e.qty > 0) || !(e.price > 0)) continue;
        const o = by.get(e.id) || { id: e.id, symbol: e.symbol, side: e.side, qty: 0, sum: 0, closing: false, t: e.t };
        by.set(e.id, { ...o, qty: o.qty + e.qty, sum: o.sum + e.qty * e.price, closing: o.closing || e.closed > 0, t: Math.max(o.t, e.t) });
    }
    const bots = o => trades.some(b => b.symbol === o.symbol && o.t >= ms(b.opened_at || b.created_at) - BOT_PAD_MS && o.t <= (b.closed_at ? ms(b.closed_at) : Infinity) + BOT_PAD_MS);
    return [...by.values()].filter(o => !bots(o)).map(o => ({ id: o.id, symbol: o.symbol, side: o.side, qty: +o.qty.toPrecision(12), price: +(o.sum / o.qty).toPrecision(10), closing: o.closing, t: iso(o.t) }));
}
export async function runFills(uid, deps) {
    const nowMs = deps.now(), main = await deps.mainExchange(uid);
    if (!main) return 0;
    const upto = await deps.fillsUpto(uid), from = Math.max(nowMs - 7 * DAY + 10 * MIN, upto ? ms(upto) - FILLS_OVERLAP_MS : 0);
    const execs = await main.executions(from, nowMs);
    const rows = manualFills(execs, execs.length ? await deps.botTrades(uid, iso(from - DAY)) : []);
    if (rows.length) await deps.saveFills(rows.map(r => ({ user_id: uid, ...r })));
    await deps.setFillsUpto(uid, iso(nowMs));
    return rows.length;
}

export async function runMirror(deps) {
    await deps.sleep(START_DELAY_MS);
    const report = { accounts: 0, fills: 0, errors: 0 };
    for (const acc of await deps.accounts()) {
        if (!(await deps.lock(acc.user_id))) continue;
        let out;
        try { out = await runAccount(acc, deps); report.accounts++; }
        catch (e) { report.errors++; out = e && e.invalid ? { status: 'invalid', enabled: false, note: 'Біржа не приймає ключ другого рахунку: ' + short(e) } : { note: 'Помилка: ' + short(e) }; }
        await deps.saveAccount(acc.user_id, { ...out, last_run_at: iso(deps.now()), locked_until: null });
    }
    if (Math.floor(deps.now() / MIN) % FILLS_EVERY_MIN === 0) for (const uid of await deps.traders()) {
        try { report.fills += await runFills(uid, deps); } catch (e) { report.errors++; }
    }
    return report;
}
