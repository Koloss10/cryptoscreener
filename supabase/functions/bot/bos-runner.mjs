// Один запуск стратегії «Злам структури» для користувача (викликає runner.mjs після звірки з біржею).
// Без мережі й бази: усе через deps. Тести: tests/bot-bos-live.test.mjs.
//
// 1) Відкриті угоди стратегії: нові закриті свічки → модель (стоп, тейки, аварійні виходи); позиції вже немає →
//    угоду закрито біржею (стоп або тейки), результат — з closed-pnl біржі. Стоп позиції на біржі = стоп моделі;
//    не вдалося поставити — позицію закриваємо (без стопа не тримаємо). Тейки — лімітні reduceOnly один раз.
// 2) Входи: лише bos.live === true, бот увімкнено, налаштування підтримуються наживо; щонайбільше один вхід за запуск,
//    сигнал — на останній закритій свічці (пропущені запуски не наздоганяємо), одна спроба на монету й свічку.
import { BOS_MAX_USD, BOS_HOLD_MIN, liveIssues, pickUniverse, toColumns, tradeCtx, seriesPausedUntil, entryFor,
    takeLegs, legLink, exitLink, manage, roundTick, REASON_UA } from './bos-live.mjs';
import { bybitWindow, bybitTickers } from './market.mjs';
import { newLink } from './core.mjs';

const MIN = 60e3;
const DUP = 110072;   // Bybit: ордер з таким orderLinkId уже є
const short = e => (e && e.message ? String(e.message).slice(0, 160) : 'error');
// Параметри ведення угоди зберігаються в угоді (зміна налаштувань не змінює вже відкриту угоду); Infinity → 'Inf' для JSON
const MG_KEYS = ['fakeNatr', 'fakeMin', 'timerMin', 'trailNatr', 'trailFrom', 'trailAfterTp', 'beAfter', 'beOff', 'beMove', 'stepStop',
    'boxMin', 'boxW', 'boxOff', 'obMin', 'obBack', 'grid', 'gridPct', 'shares', 'takerPct', 'makerPct', 'slipPct'];
export const packOpt = o => Object.fromEntries(MG_KEYS.filter(k => o[k] !== undefined).map(k => [k, o[k] === Infinity ? 'Inf' : o[k] === -Infinity ? '-Inf' : o[k]]));
export const unpackOpt = o => Object.fromEntries(Object.entries(o || {}).map(([k, v]) => [k, v === 'Inf' ? Infinity : v === '-Inf' ? -Infinity : v]));

export async function runBos(u, deps, ctx) {
    const { B, BC, now } = deps;
    const { ex, s, positions, log, notes } = ctx;
    const uid = u.user_id, nowMs = now(), nowMin = Math.floor(nowMs / MIN);
    const raw = u.settings && u.settings.bos;
    const eng = raw ? BC.toEngine(raw) : null;
    const rows = await deps.bosTrades(uid, new Date(nowMs - 3 * 864e5).toISOString());
    const posBy = new Map(positions.map(p => [p.symbol, p]));
    const candles = new Map();
    const win = async sym => {
        if (!candles.has(sym)) candles.set(sym, toColumns(await bybitWindow(sym, deps.fetchJson), nowMs));
        return candles.get(sym);
    };

    if (s.exchange !== 'bybit') {
        if (rows.some(r => r.status === 'open')) notes.push('«Злам структури»: угоди відкрито на Bybit Demo — поверніть біржу Bybit, щоб бот їх супроводжував.');
        if (eng && eng.live) notes.push('«Злам структури» не торгує: стратегія торгує лише на Bybit Demo.');
        return;
    }
    for (const t of rows.filter(r => r.status === 'open')) {
        try { await manageOne(t); } catch (e) { log.push(`${t.symbol}: супровід не вдався (${short(e)}), повторю наступного запуску`); }
    }
    if (!eng || !eng.live) return;
    if (!s.enabled) { if (!ctx.paused) notes.push('«Злам структури»: бот вимкнено, нових угод немає.'); return; }
    const issues = liveIssues(eng, s.exchange);
    if (issues.length) { notes.push('«Злам структури» не торгує: ' + issues.join('; ') + '.'); return; }
    await tryEntry();

    async function manageOne(t) {
        const pos = posBy.get(t.symbol);
        const plan = t.plan || {};
        if (!pos) return finish(t, 'exchange', 'позиції на біржі вже немає (стоп або тейки біржі)');
        const meng = { opt: unpackOpt(plan.opt) };
        const holdMin = Math.min(BOS_HOLD_MIN, s.maxHoldH * 60);
        const res = nowMin - plan.t > holdMin ? { plan, done: true, reason: 'hold' } : manage(deps.B, await win(t.symbol), plan, meng, nowMin);
        if (res.done) {
            try { await deps.closePosition(ex, t.symbol, exitLink(t.link)); }
            catch (e) { if (e && e.code !== DUP) throw e; }
            return finish({ ...t, plan: res.plan }, res.reason, `закрито: ${REASON_UA[res.reason] || res.reason}`);
        }
        const next = await protect(t, res.plan);
        await deps.updateTrade(t.id, { plan: next });
    }

    // Стоп позиції на біржі = стоп моделі; тейки — лімітні reduceOnly (один раз). Повертає оновлений план.
    async function protect(t, plan) {
        const F = await ex.filt(t.symbol);
        if (!F) throw new Error('немає правил кількості');
        const stop = roundTick(plan.ts ? plan.ts.stop : plan.stop, F.tick);
        let next = plan;
        if (plan.slEx !== stop) {
            try { await ex.tradingStop(t.symbol, { tp: 0, sl: stop }); next = { ...next, slEx: stop }; }
            catch (e) {
                log.push(`${t.symbol}: стоп на біржі не встановлено (${short(e)}) — закриваю позицію`);
                try { await deps.closePosition(ex, t.symbol, exitLink(t.link)); } catch (e2) { if (e2 && e2.code !== DUP) throw e2; }
                await finish({ ...t, plan: next }, 'sl_fail', 'закрито: не вдалося поставити стоп');
                return next;
            }
        }
        if (!plan.placed && t.qty > 0) {
            const side = plan.dir > 0 ? 'SELL' : 'BUY';
            const legs = takeLegs(+t.qty, plan, plan.shares || [], F);
            for (const L of legs) {
                try { await ex.limit(t.symbol, side, L.qty, L.px, legLink(t.link, L.k), true); }
                catch (e) {
                    if (e && e.code === DUP) continue;
                    if (e && e.expose === true) { log.push(`${t.symbol}: тейк ${L.k + 1} не прийнято (${short(e)})`); continue; }
                    return next;   // мережа: стан невідомий, повторимо (ідентифікатор той самий → дубль біржа відхилить)
                }
            }
            next = { ...next, placed: true, legs: legs.map(L => L.k) };
            if (!legs.length) log.push(`${t.symbol}: сума замала для тейків по частинах — виходи за стопом і моделлю`);
        }
        return next;
    }

    async function finish(t, reason, text) {
        for (const k of (t.plan && t.plan.legs) || []) {
            try { await ex.cancel(t.symbol, legLink(t.link, k)); } catch (e) { log.push(`${t.symbol}: тейк ${k + 1} не знято (${short(e)})`); }
        }
        let pnl = null, exit = null;
        try {
            const opened = t.opened_at ? Date.parse(t.opened_at) : Date.parse(t.created_at);
            const list = (await ex.closedPnl(t.symbol, opened)).filter(x => x.t >= opened);
            if (list.length) { pnl = list.reduce((a, x) => a + x.pnl, 0); exit = list[0].px || null; }
        } catch (e) { log.push(`${t.symbol}: результат з біржі не прочитано (${short(e)})`); }
        await deps.updateTrade(t.id, { status: 'closed', reason, exit, pnl, plan: t.plan, closed_at: new Date(nowMs).toISOString() });
        log.push(`${t.symbol}: ${text}`);
    }

    async function tryEntry() {
        const active = rows.filter(r => r.status === 'open' || r.status === 'opening');
        const maxOpen = Math.min(eng.pf.maxOpen, s.maxOpen);
        if (active.length >= maxOpen) { notes.push(`«Злам структури»: відкрито ${active.length} з ${maxOpen} угод.`); return; }
        const closedToday = await deps.closedToday(uid);
        const dayStart = new Date(nowMs); dayStart.setUTCHours(0, 0, 0, 0);
        const lossToday = -closedToday.filter(x => !x.closed_at || Date.parse(x.closed_at) >= dayStart.getTime()).reduce((a, x) => a + (+x.pnl || 0), 0);
        if (lossToday >= s.deposit * s.dailyLossPct / 100) { notes.push(`Денний ліміт збитку ${s.dailyLossPct}% досягнуто: нових угод до кінця доби немає.`); return; }
        const pausedUntil = seriesPausedUntil(tradeCtx(rows), eng.pf);
        if (pausedUntil > nowMin) { notes.push('«Злам структури»: пауза після серії збиткових угод.'); return; }

        const tickers = await bybitTickers(deps.fetchJson);
        const tick = new Map(tickers.map(x => [x.symbol, x]));
        const busy = new Set([...posBy.keys(), ...active.map(r => r.symbol)]);
        const universe = pickUniverse(tickers, eng, deps.BC.TRADFI).filter(x => !busy.has(x));
        if (!universe.length) { notes.push('«Злам структури»: немає монет, що проходять фільтри.'); return; }
        for (const sym of universe) {
            let c;
            try { c = await win(sym); } catch (e) { notes.push(`${sym}: свічки не отримано (${short(e)})`); continue; }
            if (c.t.length < 200) continue;
            const lastT = c.t[c.t.length - 1];
            const mine = rows.filter(r => r.symbol === sym);
            if (mine.some(r => r.plan && r.plan.sig === lastT)) continue;          // на цій свічці вже пробували
            const tk = tick.get(sym) || {};
            const e = entryFor(deps.B, c, eng, { vol24: +tk.turnover24h || 0, trades: tradeCtx(mine) }, +tk.lastPrice);
            if (!e) continue;
            if (e.skip) { notes.push(`${sym}: сигнал пропущено — ${e.skip}`); continue; }
            await enter(sym, e.plan, +tk.lastPrice);
            return;
        }
        notes.push(`«Злам структури»: сигналу немає (${universe.length} монет).`);
    }

    async function enter(sym, plan0, price) {
        const notional = Math.min(eng.stake, BOS_MAX_USD), lev = s.lev;
        const p = { ...plan0, i: 0 };
        const plan = { ...plan0, opt: packOpt(eng.opt), shares: deps.B.openTrade(p, Object.assign({}, deps.B.DEFAULTS, eng.opt)).shares };
        const side = plan.dir > 0 ? 'long' : 'short', link = newLink(deps.rand);
        const id = await deps.insertTrade({ user_id: uid, exchange: 'bybit', symbol: sym, side, notional, lev, sl: plan.stop, tp: plan.target,
            entry: price, link, status: 'opening', strategy: 'bos', plan });
        let f;
        try { f = await deps.marketNotional(ex, sym, side === 'long' ? 'BUY' : 'SELL', notional, lev, link); }
        catch (e) {
            if (e && e.expose === true) { await deps.updateTrade(id, { status: 'failed', note: short(e) }); log.push(`${sym}: біржа відхилила вхід: ${short(e)}`); }
            else log.push(`${sym}: відповідь біржі не отримано, перевірю наступного запуску`);
            return;
        }
        const t = { id, symbol: sym, link, qty: f.qty, plan };
        await deps.updateTrade(id, { status: 'open', entry: f.price || price, qty: f.qty, opened_at: new Date(nowMs).toISOString() });
        log.push(`${sym}: «Злам структури» — вхід ${side === 'long' ? 'LONG' : 'SHORT'} на ${notional} USDT`);
        posBy.set(sym, { symbol: sym });
        const next = await protect({ ...t, created_at: new Date(nowMs).toISOString(), opened_at: new Date(nowMs).toISOString() }, plan);
        await deps.updateTrade(id, { plan: next });
    }
}
