// Один запуск стратегій для користувача (викликає runner.mjs після звірки з біржею): «Злам структури» (strategy = 'bos')
// і стратегії каталогу (js/trade/strat-core.js, копія поруч; strategy = id, налаштування — settings.strat[id] = { p, live, own?, syms? }).
// Без мережі й бази: усе через deps. Тести: tests/bot-bos-live.test.mjs, tests/bot-strat-live.test.mjs.
//
// 1) Відкриті угоди будь-якої стратегії (план угоди несе свої параметри ведення в plan.opt): нові закриті свічки → модель (стоп, тейки, аварійні виходи); позиції вже немає →
//    угоду закрито біржею (стоп або тейки), результат — з closed-pnl біржі. Стоп позиції на біржі = стоп моделі;
//    не вдалося поставити — позицію закриваємо (без стопа не тримаємо). Тейки — лімітні reduceOnly один раз.
// 2) Входи «Зламу структури»: лише bos.live === true, бот увімкнено, налаштування підтримуються наживо.
// 3) Входи каталогу (свої виходи settings.strat[id].exits — стоп, тейк, сітка, беззбиток, трейлінг замість профілю, у %, NATR або тіках біржі): лише live === true, бот увімкнено, монети — свої монети стратегії (не вибрано — пари бота), сума — за ризиком бота (≤ BOS_MAX_USD), пауза профілю.
// 3а) Плотності (den-live.mjs): той самий шлях, що й каталог, але сигнал — зі стакану Bybit (раз на запуск); «Відскок» виходить,
//    коли заявка зникла; «Пробій» пам'ятає заявки між запусками (deps.loadWalls / saveWalls → bot_settings.walls).
// 4) Усереднення (DCA, dca-live.mjs): вхід без сигналу на вільній монеті, — після інших стратегій; кілька угод на різних монетах,
//    усі разом — не більше min(DCA_MAX_USD, депозит).
// «Де шукати» (settings.strat[id].scan, scan-core.js → deps.X): розклад → монети (свої або весь ринок) за тікерами → сигнал → фільтри за свічками;
//    показник не пораховано — входу немає. Усереднення — лише свої монети, фільтри й розклад ті самі.
// Разом щонайбільше один вхід за запуск, сигнал — на останній закритій свічці (пропущені запуски не наздоганяємо),
// одна спроба на монету й свічку для кожної стратегії; угод одночасно (усіх стратегій) — не більше maxOpen бота.
// Місць немає або денний ліміт збитку (hold) — каталог шукає далі, але не входить: сигнали з причиною пропуску — у watch.mjs.
// Запобіжники бота (ctx.guard, guards.mjs): заблоковані монети пропускаються, вхід понад стелю маржі не надсилається.
import { BOS_MAX_USD, BOS_HOLD_MIN, liveIssues, pickUniverse, toColumns, tradeCtx, seriesPausedUntil, entryFor,
    takeLegs, legLink, exitLink, manage, roundTick, REASON_UA } from './bos-live.mjs';
import { bybitWindow, bybitTickers } from './market.mjs';
import { newLink, closeFully } from './core.mjs';
import { refusal } from './account.mjs';
import { tpShort, stratLosing } from './guards.mjs';
import { manageDca, dropOrders, dcaEntrySize, dcaNewPlan, dcaBudgetOf } from './dca-live.mjs';
import * as DN from './den-live.mjs';
import { resultOf, settle, needQty, KEEP_MS } from './settle.mjs';
import { createWatch } from './watch.mjs';
import { crowdReader } from './crowd.mjs';

const MIN = 60e3;
const DUP = 110072;   // Bybit: ордер з таким orderLinkId уже є
// Скільки часу запуск шукає сигнали на монетах стратегій (свічки — 2 запити на монету); решта монет — наступного запуску
export const SCAN_MS = 45e3;
// Результат закриття біржа записує із затримкою: питаємо кілька разів, решту дочитає settle() наступного запуску
const RESULT_TRIES = 3, RESULT_WAIT_MS = 1000;
const short = e => (e && e.message ? String(e.message).slice(0, 160) : 'error');
// Параметри ведення угоди зберігаються в угоді (зміна налаштувань не змінює вже відкриту угоду); Infinity → 'Inf' для JSON
const MG_KEYS = ['fakeNatr', 'fakeMin', 'timerMin', 'trailNatr', 'trailFrom', 'trailAfterTp', 'beAfter', 'beOff', 'beMove', 'stepStop',
    'boxMin', 'boxW', 'boxOff', 'obMin', 'obBack', 'grid', 'gridPct', 'shares', 'takerPct', 'makerPct', 'slipPct'];
export const packOpt = o => Object.fromEntries(MG_KEYS.filter(k => o[k] !== undefined).map(k => [k, o[k] === Infinity ? 'Inf' : o[k] === -Infinity ? '-Inf' : o[k]]));
export const unpackOpt = o => Object.fromEntries(Object.entries(o || {}).map(([k, v]) => [k, v === 'Inf' ? Infinity : v === '-Inf' ? -Infinity : v]));

// Угоди стратегій одного бота: спершу супровід відкритих, повертає { enter(acc, until) } — пошук входів.
// acc — спільний стан рахунку (account.mjs); until — до якого часу шукати (час запуску ділиться між ботами).
export async function bosJob(u, deps, ctx) {
    const { B, BC, now } = deps;
    const { ex, s, positions, log, notes } = ctx;
    const guard = ctx.guard || { coinBlock: () => null, marginLeft: Infinity };
    const blockedSeen = new Set();
    // Монета заблокована запобіжником? Причину пишемо в статус один раз за запуск
    const blocked = sym => {
        const why = guard.coinBlock(sym);
        if (why && !blockedSeen.has(sym)) { blockedSeen.add(sym); notes.push(`${sym}: ${why}.`); }
        return !!why;
    };
    const uid = u.user_id, nowMs = now(), nowMin = Math.floor(nowMs / MIN);
    const raw = u.settings && u.settings.bos;
    const eng = raw ? BC.toEngine(raw) : null;
    const rows = await deps.stratTrades(uid, new Date(nowMs - 3 * 864e5).toISOString());
    const bosRows = rows.filter(r => r.strategy === 'bos');
    const allLive = deps.SC ? deps.SC.liveList(u.settings && u.settings.strat) : [];
    const lives = allLive.filter(x => x.id !== (deps.SC && deps.SC.DCA_ID));
    const dcaLive = allLive.find(x => x.id === (deps.SC && deps.SC.DCA_ID)) || null;
    const posBy = new Map(positions.map(p => [p.symbol, p]));
    const candles = ctx.candles || new Map();      // закриті свічки спільні для всіх ботів користувача; ключ — монета й хвилина
    let acc = { block: null, holder: () => null }, until = nowMs + SCAN_MS;
    let tickCache = null;
    const books = new Map();
    const bookOf = async sym => {
        if (!books.has(sym)) books.set(sym, await DN.bybitBook(sym, deps.fetchJson, deps.D));
        return books.get(sym);
    };
    const coinsBy = new Map();      // стратегія → монети цього запуску (coinsFor)
    let walls = null, wallsDirty = false, wallsBad = false;
    const win = async sym => {
        const key = sym + '@' + nowMin;
        if (!candles.has(key)) candles.set(key, toColumns(await bybitWindow(sym, deps.fetchJson), nowMs));
        return candles.get(key);
    };

    if (s.exchange !== 'bybit') {
        if (rows.some(r => r.status === 'open')) notes.push('«Злам структури»: угоди відкрито на Bybit Demo — поверніть біржу Bybit, щоб бот їх супроводжував.');
        if (eng && eng.live) notes.push('«Злам структури» не торгує: стратегія торгує лише на Bybit Demo.');
        if (allLive.length) notes.push('Стратегії каталогу не торгують: вони працюють лише на Bybit Demo.');
        return { enter: async () => {} };
    }
    const crowdOf = crowdReader({ C: deps.C, fetchJson: deps.fetchJson, nowMs });
    const watch = createWatch({ uid, deps, nowMs, bookIds: (deps.SC && deps.SC.BOOK_IDS) || [], crowdOf: deps.C ? crowdOf : null });
    let hold = null;                // { code, text } — нових входів цього запуску вже не буде
    const off = new Map();          // стратегія на паузі через збитки → текст причини (stratPauses)
    const holdOn = (code, text) => { hold = { code, text }; };
    let sent = null;                // чим закінчився останній open(): null — увійшов, { code, text } — ні
    for (const t of rows.filter(r => r.status === 'open')) {
        try { await manageOne(t); } catch (e) { log.push(`${t.symbol}: супровід не вдався (${short(e)}), повторю наступного запуску`); }
    }
    await settleOld();          // до перевірки денного ліміту: він має бачити справжні збитки
    const bosOn = !!(eng && eng.live);
    return { enter };

    async function enter(account, end) {
        if (!bosOn && !allLive.length) return;
        if (account) acc = account;
        if (end !== undefined) until = end;
        if (!s.enabled) {
            if (!ctx.paused) notes.push('Стратегії: бот вимкнено, нових угод немає.');
            watch.hold(ctx.paused ? 'pause' : 'off', ctx.paused ? notes[0] : 'Бот вимкнено.');
            await watch.flush();
            return;
        }
        await stratPauses();
        try { await search(); } finally { if (hold) watch.hold(hold.code, hold.text); await watch.flush(); }
    }

    // Автопауза збиткових стратегій (guards.mjs, stratN / stratLoss). Поставлена пауза діє, доки власник її не зніме.
    // Угоди не прочитано — у сумніві ця стратегія цього запуску не входить.
    async function stratPauses() {
        const marks = (u.settings && u.settings._stratPause) || {};
        for (const id of [...(bosOn ? ['bos'] : []), ...allLive.map(x => x.id)]) {
            const m = (Object.hasOwn(marks, id) && marks[id]) || {}, name = id === 'bos' ? 'Злам структури' : nameOf(id);
            if (m.at) { off.set(id, `«${name}» на паузі через збитки, доки ви не натиснете «Відновити» на її картці.`); continue; }
            if (!(s.stratN > 0) || !deps.stratClosed) continue;
            let why;
            try { why = stratLosing(s, await deps.stratClosed(uid, id, m.from || null, s.stratN)); }
            catch (e) { off.set(id, `«${name}»: останні угоди не прочитано (${short(e)}), нових входів цього запуску немає.`); continue; }
            if (!why) continue;
            const text = `«${name}» на паузі: ${why}.`;
            off.set(id, text + ' Нових угод немає, доки ви не натиснете «Відновити».');
            try { await deps.pauseStrat(uid, id, text); ctx.events.push({ kind: 'pause', symbol: null, text: text + ' Решта стратегій торгує далі.' }); }
            catch (e) { console.error('bot strat pause failed:', short(e)); }      // не записалось — цього запуску не входимо, спробуємо ще раз за хвилину
        }
        notes.push(...off.values());
    }

    async function search() {
        if (activeCount() >= s.maxOpen) holdOn('slots', `Стратегії: відкрито ${activeCount()} з ${s.maxOpen} угод.`);
        else if (acc.block) holdOn(acc.block.code, acc.block.text);
        else if (await lossHit()) holdOn('loss', `Денний ліміт збитку ${s.dailyLossPct}% досягнуто: нових угод до кінця доби немає.`);
        if (hold) notes.push(hold.text);
        if (bosOn) {
            const issues = liveIssues(eng, s.exchange);
            await explained('bos', async () => {
                if (issues.length) notes.push('«Злам структури» не торгує: ' + issues.join('; ') + '.');
                else if (off.has('bos')) return;
                else if (!hold && await tryEntry()) afterEntry();
            });
        }
        if (lives.length) await tryStrats();
        if (dcaLive) await explained(deps.SC.DCA_ID, async () => { if (!hold && !off.has(deps.SC.DCA_ID)) await tryDca(); });
    }
    // Щонайбільше один вхід за запуск: далі лише облік сигналів
    function afterEntry() { if (!hold) holdOn(activeCount() + 1 >= s.maxOpen ? 'slots' : 'one', 'Щойно відкрито угоду: наступний вхід — не раніше ніж за хвилину.'); }
    // Стратегія без рівнів для показу: пояснення — те, що вона сама написала в статус
    async function explained(id, fn) {
        const n = notes.length;
        await fn();
        watch.item(id, null, { k: 'text', t: (off.get(id) || (hold ? hold.text : notes[n] || 'Шукає вхід.')).slice(0, 200) });
    }

    function activeCount() { return rows.filter(r => r.status === 'open' || r.status === 'opening').length; }
    async function lossHit() {
        const closedToday = await deps.closedToday(uid);
        const dayStart = new Date(nowMs); dayStart.setUTCHours(0, 0, 0, 0);
        const loss = -closedToday.filter(x => !x.closed_at || Date.parse(x.closed_at) >= dayStart.getTime()).reduce((a, x) => a + (+x.pnl || 0), 0);
        return loss >= s.deposit * s.dailyLossPct / 100;
    }

    async function manageOne(t) {
        const pos = posBy.get(t.symbol);
        const plan = t.plan || {};
        if (t.close_req) return closeAsked(t, plan, pos);
        if (plan.kind === 'dca') return dcaOne(t, pos);
        if (!pos) return finish(t, 'exchange', 'позиції на біржі вже немає (стоп або тейки біржі)');
        if (plan.strat === 'denBounce' && plan.wall && deps.D && await wallLeft(t, plan)) {
            try { await deps.closePosition(ex, t.symbol, exitLink(t.link)); }
            catch (e) { if (e && e.code !== DUP) throw e; }
            return finish(t, 'wall', 'закрито: заявка, від якої входили, зникла');
        }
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

    // «Закрити зараз» (bot_stop). В усереднення спершу знімаємо страхувальні, щоб вони не відкрили позицію знову.
    // Не все знято чи закрито — угода лишається відкритою, повторимо наступного запуску.
    async function closeAsked(t, plan, pos) {
        const dca = plan.kind === 'dca';
        if (dca && await dropOrders(t, plan, { ex, log })) return;
        if (pos) {
            const { left } = await closeFully(ex, deps, t.symbol);
            if (left) { log.push(`${t.symbol}: закрито не все (лишилось ${left}), повторю`); return; }
        }
        await finish(dca ? { ...t, plan: { ...plan, legs: [] } } : t, 'manual', 'закрито на ваше прохання');
    }

    // «Відскок від плотності»: чи зникла заявка, від якої входили (стакан не прочитано — перевіримо наступного запуску)
    async function wallLeft(t, plan) {
        try { return DN.wallGone(await bookOf(t.symbol), plan.wall); }
        catch (e) { notes.push(`${t.symbol}: стакан не отримано (${short(e)}), заявку перевірю наступного запуску`); return false; }
    }

    // «Пробій плотності»: пам'ять заявок між запусками; не прочиталась — не перезаписуємо
    async function wallMem() {
        if (walls) return walls;
        try { const w = deps.loadWalls ? await deps.loadWalls(uid) : null; walls = w && typeof w === 'object' && !Array.isArray(w) ? { ...w } : {}; }
        catch (e) { walls = {}; wallsBad = true; notes.push(`«Пробій плотності»: пам'ять заявок не прочитано (${short(e)})`); }
        return walls;
    }
    async function saveWalls() {
        if (!wallsDirty || wallsBad || !deps.saveWalls) return;
        const x = lives.find(q => q.id === 'denBreak'), keep = new Set(x ? (coinsBy.get(x.id) || []) : []);
        const out = Object.fromEntries(Object.entries(walls).filter(([k, v]) => keep.has(k) && Array.isArray(v) && v.length));
        try { await deps.saveWalls(uid, out); } catch (e) { notes.push(`«Пробій плотності»: пам'ять заявок не збережено (${short(e)})`); }
    }
    // Монети стратегії на цей запуск з урахуванням «Де шукати»; поза розкладом — жодної
    async function coinsFor(x) {
        const list = deps.SC.symsFor(x, s.symbols);
        if (!x.scan) return list;
        const name = nameOf(x.id);
        if (!deps.X.schedOpen(x.scan, nowMs)) { notes.push(`«${name}»: зараз поза розкладом.`); return []; }
        const out = deps.X.pickCoins(x.scan, list, [...(await tickers()).values()]);
        if (!out.length) notes.push(`«${name}»: жодна монета не проходить фільтри.`);
        return out;
    }
    // Фільтри за натовпом і великими: запит лише тоді, коли такий фільтр задано; немає даних — вхід не дозволено
    async function crowdMiss(scan, sym, dir) {
        return deps.X.needs(scan, 'crowd') ? deps.X.failed(scan, 'crowd', deps.C ? deps.C.sideMetrics(await crowdOf(sym), dir) : {}) : null;
    }
    function nameOf(id) { return deps.SC.LIST.find(q => q.id === id).name; }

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
        const { pnl, exit, fee } = await resultNow(t);
        await deps.updateTrade(t.id, { status: 'closed', reason, exit, pnl, ...(fee === null ? {} : { fee }), plan: t.plan, closed_at: new Date(nowMs).toISOString() });
        log.push(`${t.symbol}: ${text}`);
    }

    // Неповний результат не записуємо: порожній видно як «без результату», і його дочитає settle()
    async function resultNow(t) {
        const from = Date.parse(t.opened_at || t.created_at);
        try {
            for (let i = 0; i < RESULT_TRIES; i++) {
                if (i && deps.sleep) await deps.sleep(RESULT_WAIT_MS);
                const r = resultOf(await closedNow(t.symbol, from), { from, qty: needQty(t) });
                if (r && r.full) return r;
            }
        } catch (e) { log.push(`${t.symbol}: результат з біржі не прочитано (${short(e)}), дочитаю пізніше`); }
        return { pnl: null, exit: null, fee: null };
    }
    // closedRange (settle.mjs) віддає й комісії; без нього — закриття, як їх читає exchanges.ts
    function closedNow(sym, from) { return ex.closedRange ? ex.closedRange(sym, Math.max(from, nowMs - KEEP_MS), deps.now() + MIN) : ex.closedPnl(sym, from); }

    async function settleOld() {
        try {
            const r = await settle(uid, ex, deps, nowMs);
            if (r.n) log.push(`Результати з біржі дочитано: ${r.n}, разом ${r.sum.toFixed(2)} USDT`);
            if (r.error) notes.push(`Результати угод дочитаю пізніше (${short(r.error)}).`);
        } catch (e) { notes.push(`Результати угод дочитаю пізніше (${short(e)}).`); }
    }

    async function tryEntry() {
        const active = rows.filter(r => r.status === 'open' || r.status === 'opening');
        const maxOpen = Math.min(eng.pf.maxOpen, s.maxOpen);
        if (active.length >= maxOpen) { notes.push(`«Злам структури»: відкрито ${active.length} з ${maxOpen} угод.`); return false; }
        const pausedUntil = seriesPausedUntil(tradeCtx(bosRows), eng.pf);
        if (pausedUntil > nowMin) { notes.push('«Злам структури»: пауза після серії збиткових угод.'); return false; }
        const bosMargin = Math.min(eng.stake, BOS_MAX_USD) / Math.max(1, s.lev || 1);       // сума фіксована — перевіряємо один раз до пошуку
        if (bosMargin > guard.marginLeft) { notes.push(`«Злам структури»: маржа ${bosMargin.toFixed(0)} USDT більша за вільну до стелі (${guard.marginLeft.toFixed(0)} USDT).`); return false; }

        const tick = await tickers();
        const busy = new Set([...posBy.keys(), ...active.map(r => r.symbol)]);
        const universe = pickUniverse([...tick.values()], eng, deps.BC.TRADFI).filter(x => !busy.has(x) && !acc.holder(x) && !guard.coinBlock(x));
        if (!universe.length) { notes.push('«Злам структури»: немає монет, що проходять фільтри.'); return false; }
        for (const sym of universe) {
            let c;
            try { c = await win(sym); } catch (e) { notes.push(`${sym}: свічки не отримано (${short(e)})`); continue; }
            if (c.t.length < 200) continue;
            const lastT = c.t[c.t.length - 1];
            const mine = bosRows.filter(r => r.symbol === sym);
            if (mine.some(r => r.plan && r.plan.sig === lastT)) continue;          // на цій свічці вже пробували
            const tk = tick.get(sym) || {};
            const e = entryFor(deps.B, c, eng, { vol24: +tk.turnover24h || 0, trades: tradeCtx(mine) }, +tk.lastPrice);
            if (!e) continue;
            if (e.skip) { notes.push(`${sym}: сигнал пропущено — ${e.skip}`); watch.setup('bos', sym, { sig: lastT, price: +tk.lastPrice }, { code: 'price', text: e.skip }); continue; }
            const p = { ...e.plan, i: 0 };
            const plan = { ...e.plan, opt: packOpt(eng.opt), shares: deps.B.openTrade(p, Object.assign({}, deps.B.DEFAULTS, eng.opt)).shares };
            const done = await open(sym, plan, +tk.lastPrice, { strategy: 'bos', notional: Math.min(eng.stake, BOS_MAX_USD), label: 'Злам структури' });
            watch.setup('bos', sym, { dir: plan.dir, sig: lastT, price: +tk.lastPrice, level: plan.level }, sent);
            if (done) return true;
        }
        notes.push(`«Злам структури»: сигналу немає (${universe.length} монет).`);
        return false;
    }

    // Тікери всього ринку — один запит на запуск
    async function tickers() {
        if (!tickCache) tickCache = new Map((await bybitTickers(deps.fetchJson)).map(x => [x.symbol, x]));
        return tickCache;
    }

    // Стратегії каталогу: сигнал на останній закритій свічці своїх монет стратегії (не вибрано — пар бота);
    // SC.liveSignal — той самий, що й у перевірці на історії. Монета з відкритою угодою чи позицією зайнята для всіх стратегій.
    async function tryStrats() {
        try { return await scanStrats(); } finally { await saveWalls(); }
    }
    async function scanStrats() {
        const SC = deps.SC, active = rows.filter(r => r.status === 'open' || r.status === 'opening');
        const busy = new Set([...posBy.keys(), ...active.map(r => r.symbol)]);
        const tick = await tickers();
        // пари «стратегія × монета»; кожен запуск починає з іншого місця (за хвилиною), тож за межею часу черга доходить до всіх
        for (const x of lives) {
            const n = notes.length, list = await coinsFor(x);
            coinsBy.set(x.id, list);
            if (!list.length) watch.item(x.id, null, { k: 'text', t: (notes[n] || 'Монет не вибрано.').slice(0, 200) });
        }
        const all = lives.flatMap(x => coinsBy.get(x.id).map(sym => ({ x, sym, shut: off.has(x.id) ? { code: 'losing', text: 'стратегія на паузі через збитки' } : acc.holder(sym) ? { code: 'other', text: `монету тримає ${acc.holder(sym)}` } : busy.has(sym) ? { code: 'busy', text: 'на цій монеті вже є відкрита угода' }
            : blocked(sym) ? { code: 'guard', text: guard.coinBlock(sym) } : null })));
        const turn = list => { const off = list.length ? nowMin % list.length : 0; return [...list.slice(off), ...list.slice(0, off)]; };
        // спершу монети, де можна увійти; зайняті — наприкінці й лише для обліку сигналів
        const free = turn(all.filter(q => !q.shut)), queue = [...free, ...turn(all.filter(q => q.shut))];
        const wasHold = !!hold;
        let checked = 0, entered = false;
        for (const { x, sym, shut } of queue) {
            const { id, p } = x, pr = SC.profile(id, x), name = nameOf(id);        // x.own — числа профілю «Свій»
            if (deps.now() > until) {
                if (checked >= free.length) break;
                notes.push(`Стратегії: за цей запуск перевірено ${checked} з ${free.length} монет, решта — наступних запусків.`); return entered;
            }
            if (!shut) checked++;
            const mine = rows.filter(r => r.symbol === sym && r.strategy === id);
            const lastExit = Math.max(-Infinity, ...mine.filter(r => r.closed_at).map(r => Date.parse(r.closed_at)));
            // чому не можна увійти саме тут: монета зайнята чи заблокована, пауза профілю після угоди, немає місця
            const block = shut || (nowMs - lastExit < pr.pause * MIN ? { code: 'pause', text: `пауза ${pr.pause} хв після минулої угоди` } : null);
            let c;
            try { c = await win(sym); } catch (e) { notes.push(`${sym}: свічки не отримано (${short(e)})`); continue; }
            if (c.t.length < 200) continue;
            const lastT = c.t[c.t.length - 1];
            if (mine.some(r => r.plan && r.plan.sig === lastT)) continue;      // на цій свічці вже пробували
            const L = SC.BOOK_IDS && SC.BOOK_IDS.includes(id) ? await bookSignal(id, sym, c, pr) : SC.liveState(id, c, x);
            if (!L) continue;
            watch.item(id, sym, L.watch, block && block.code);
            if (!L.sig) continue;
            const price = +(tick.get(sym) || {}).lastPrice, fact = { dir: L.sig.dir, sig: lastT, price, level: L.sig.level };
            const skip = (code, text) => { if (!block && !hold) notes.push(`${sym}: сигнал «${name}» пропущено — ${text}`); watch.setup(id, sym, fact, { code, text }); };
            const miss = x.scan ? deps.X.failed(x.scan, 'candle', deps.X.candleMetrics(c, L.sig.dir)) || await crowdMiss(x.scan, sym, L.sig.dir) : null;
            if (miss) { skip('filter', miss); continue; }
            const exits = x.exits || null;
            let F = null;                                                        // свої виходи: тіки — крок ціни біржі
            if (exits) { try { F = await ex.filt(sym); } catch (e) { skip('tick', `правила ціни біржі не отримано (${short(e)})`); continue; } }
            const pl = SC.plan(0, L.sig, price, L.natr, pr, exits, F && F.tick);
            if (!pl && exits && !(F && F.tick > 0) && [exits.sl, exits.tp].some(d => d && d.u === 'tick')) { skip('tick', 'біржа не дала крок ціни для виходів у тіках'); continue; }
            if (!pl) { skip('price', 'ціна вже за стопом або тейком'); continue; }
            const notional = Math.floor(Math.min(BOS_MAX_USD, s.deposit * s.riskPct / 100 / (Math.abs(pl.entry - pl.stop) / pl.entry)));
            if (notional < 5) { skip('small', 'сума за ризиком менша за 5 USDT'); continue; }
            if (block || hold) { skip((block || hold).code, (block || hold).text); continue; }
            const opt = SC.mgOpt(pr, exits, pl, F && F.tick);
            const plan = { v: 1, t: lastT + 1, sig: lastT, dir: pl.dir, entry: pl.entry, stop: pl.stop, target: pl.target, takes: pl.takes,
                level: pl.level, cas: [], natr: pl.natr, u: pl.u, opt: packOpt(opt), shares: deps.B.openTrade(pl, opt).shares, strat: id, prof: x.own ? 'own' : p,
                ...(L.sig.wall ? { wall: L.sig.wall } : {}), ...(L.sig.eaten ? { eaten: L.sig.eaten } : {}), ...(exits ? { exits: true } : {}) };
            const done = await open(sym, plan, price, { strategy: id, notional, label: name });
            watch.setup(id, sym, fact, sent);
            if (done) { entered = true; busy.add(sym); afterEntry(); }
        }
        if (entered || wasHold) return entered;
        notes.push(free.length ? `Стратегії каталогу: сигналу немає (${lives.length} стратегій, ${checked} перевірок монет).` : [...coinsBy.values()].some(l => l.length) ? `Стратегії: усі вибрані монети зайняті${off.size ? ' або стратегії на паузі' : ''}.` : 'Стратегії каталогу: зараз немає монет для пошуку.');
        return false;
    }

    // Сигнал плотностей зі стакану: { sig або null, natr, watch }; null — стакану немає. NATR — зі свічок (для ведення угоди, як в інших стратегій)
    async function bookSignal(id, sym, c, pr) {
        if (!deps.D) return null;
        let bk;
        try { bk = await bookOf(sym); } catch (e) { notes.push(`${sym}: стакан не отримано (${short(e)})`); return null; }
        const px = +((tickCache && tickCache.get(sym)) || {}).lastPrice;
        if (!(px > 0)) return null;
        let sg;
        if (id === 'denBreak') {
            const mem = await wallMem(), r = DN.breakStep(deps.D, bk, px, pr, mem[sym], nowMin);
            mem[sym] = r.list; wallsDirty = true; sg = r.sig;
        } else sg = DN.bounceSig(deps.D, bk, px, pr);
        const ns = deps.B.natrSeries(c, 14, 5), natr = ns[ns.length - 1];
        return { sig: natr > 0 ? sg : null, natr, watch: DN.bookWatch(deps.D, bk, px, pr, id === 'denBreak') };
    }

    function dcaEnv(t, pos) {
        return { ex, deps, s, nowMs, log, pos, finish,
            save: async plan => { t.plan = plan; await deps.updateTrade(t.id, { plan }); } };
    }
    function dcaOne(t, pos) { return manageDca(t, dcaEnv(t, pos)); }

    // Усереднення: вхід без сигналу на першій вільній зі своїх монет (не вибрано — пар бота) після паузи профілю;
    // кілька угод на різних монетах, бюджети всіх угод DCA разом — у межах спільної стелі (dcaEntrySize, used)
    async function tryDca() {
        const SC = deps.SC, pr = SC.profile(SC.DCA_ID, dcaLive);
        const active = rows.filter(r => r.status === 'open' || r.status === 'opening');
        const used = active.filter(r => r.strategy === SC.DCA_ID).reduce((a, r) => a + dcaBudgetOf(SC, r.plan), 0);
        // DCA входить без сигналу: коли торгують і інші стратегії, лишаємо їм хоча б одне місце
        if ((bosOn || lives.length) && active.length + 1 >= s.maxOpen) {
            notes.push(`«Усереднення» чекає: поруч з іншими стратегіями йому потрібне вільне місце понад одне («Угод одночасно» зараз ${s.maxOpen}).`);
            return false;
        }
        const busy = new Set([...posBy.keys(), ...active.map(r => r.symbol)]);
        const tick = await tickers();
        const small = [];
        for (const sym of (await coinsFor(dcaLive)).filter(x => !busy.has(x) && !acc.holder(x) && !blocked(x))) {
            const mine = rows.filter(r => r.symbol === sym && r.strategy === SC.DCA_ID);
            const lastExit = Math.max(-Infinity, ...mine.map(r => Date.parse(r.closed_at || r.created_at)));
            if (nowMs - lastExit < pr.pause * MIN) continue;
            const price = +(tick.get(sym) || {}).lastPrice;
            if (!(price > 0)) continue;
            const F = await ex.filt(sym);
            if (!F) continue;
            const z = dcaEntrySize(SC, dcaLive, s, F, price, used);
            if (z.skip) { small.push(`${sym}: ${z.skip}`); continue; }
            const plan = dcaNewPlan(SC, dcaLive, nowMin, z.first);
            const far = dcaLive.scan ? await crowdMiss(dcaLive.scan, sym, plan.dir) : null;
            if (far) { small.push(`${sym}: ${far}`); continue; }
            if (dcaLive.scan && deps.X.needs(dcaLive.scan, 'candle')) {
                let c;
                try { c = await win(sym); } catch (e) { notes.push(`${sym}: свічки не отримано (${short(e)})`); continue; }
                const miss = deps.X.failed(dcaLive.scan, 'candle', deps.X.candleMetrics(c, plan.dir));
                if (miss) { small.push(`${sym}: ${miss}`); continue; }
            }
            if (await open(sym, { ...plan, budget: z.budget, stop: price * (1 - plan.dir * plan.slPct / 100), target: price * (1 + plan.dir * plan.tpPct / 100) }, price,
                { strategy: SC.DCA_ID, notional: z.first, label: 'Усереднення', budget: z.budget, loss: z.loss, over: z.over })) return true;
        }
        notes.push(small.length ? `«Усереднення» не входить — ${small.join('; ')}.` : '«Усереднення»: вільної пари немає або триває пауза після угоди.');
        return false;
    }

    // false — вхід не надсилали (стеля маржі, замалий тейк); true — спробували (навіть якщо біржа відхилила: один вхід за запуск)
    async function open(sym, plan, price, { strategy, notional, label, budget, loss, over }) {
        const lev = s.lev;
        sent = null;
        const near = tpShort(s, price, plan.target);
        if (near) {
            sent = { code: 'fee', text: near };
            notes.push(`${sym}: «${label}» пропущено — ${near}.`);
            return false;
        }
        const margin = (budget || notional) / Math.max(1, lev || 1);
        if (margin > guard.marginLeft) {
            const text = `маржа ${margin.toFixed(0)} USDT більша за вільну до стелі (${guard.marginLeft.toFixed(0)} USDT)`;
            sent = { code: 'margin', text };
            notes.push(`${sym}: «${label}» пропущено — ${text}.`);
            return false;
        }
        const side = plan.dir > 0 ? 'long' : 'short', link = newLink(deps.rand);
        let id;
        try {
            id = await deps.insertTrade({ user_id: uid, exchange: 'bybit', symbol: sym, side, notional, lev, sl: plan.stop, tp: plan.target,
                entry: price, link, status: 'opening', strategy, plan });
        } catch (e) {
            const no = refusal(e);
            if (!no) throw e;
            sent = { code: no.code, text: `«${label}»: входу немає — ${no.text}` };
            holdOn(no.code, sent.text + '.'); notes.push(hold.text);
            return true;
        }
        let f;
        try { f = await deps.marketNotional(ex, sym, side === 'long' ? 'BUY' : 'SELL', notional, lev, link); }
        catch (e) {
            if (e && e.expose === true) { await deps.updateTrade(id, { status: 'failed', note: short(e) }); log.push(`${sym}: біржа відхилила вхід: ${short(e)}`); sent = { code: 'exchange', text: `біржа відхилила вхід: ${short(e)}` }; }
            else { log.push(`${sym}: відповідь біржі не отримано, перевірю наступного запуску`); sent = { code: 'unknown', text: 'відповідь біржі не отримано, результат видно в угодах' }; }
            return true;
        }
        const t = { id, symbol: sym, link, qty: f.qty, plan };
        await deps.updateTrade(id, { status: 'open', entry: f.price || price, qty: f.qty, opened_at: new Date(nowMs).toISOString() });
        log.push(`${sym}: «${label}» — вхід ${side === 'long' ? 'LONG' : 'SHORT'} на ${notional} USDT` + (budget ? ` (усього до ${Math.floor(budget)} USDT з докупівлями, найбільший збиток до ${Math.ceil(loss)} USDT${over ? ' — більше за ризик бота' : ''})` : ''));
        posBy.set(sym, { symbol: sym });
        if (plan.kind === 'dca') {
            const pos = (await ex.positions(sym)).find(x => x.symbol === sym && x.amt !== 0) || { symbol: sym, amt: plan.dir * f.qty, entry: f.price || price, sl: 0 };
            await dcaOne({ ...t, entry: f.price || price, opened_at: new Date(nowMs).toISOString() }, pos);
            return true;
        }
        const next = await protect({ ...t, created_at: new Date(nowMs).toISOString(), opened_at: new Date(nowMs).toISOString() }, plan);
        await deps.updateTrade(id, { plan: next });
        return true;
    }
}
