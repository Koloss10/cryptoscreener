// Один запуск серверного бота Scope (за розкладом раз на хвилину). Без Deno і мережі: усе передається в deps.
// index.ts звʼязує deps із Supabase і біржами. Тести: tests/bot-runner.test.mjs.
//
// Порядок для кожного користувача:
// 1) немає перевіреного ключа → нічого не робимо;
// 2) ордери «opening» з попереднього запуску (відповідь біржі загубилась) читаємо за ідентифікатором, НОВОГО НЕ НАДСИЛАЄМО;
// 3) угоди бота без позиції на біржі (закрили вручну або спрацював стоп біржі) позначаємо закритими;
// 4) ринкові дані → decide() → спершу закриття, потім щонайбільше один вхід;
// 5) вхід: запис «opening» у базу ДО ордера (з ідентифікатором), ордер один раз, без повторів;
//    на Bybit Demo — ще й стоп і тейк на біржі (на Binance Testnet бот закриває сам за ціною);
// 6) стратегії (bos-runner.mjs): «Злам структури» (strategy = 'bos') і стратегії каталогу (strat-core.js, strategy = id).
//    Угоди зі стратегією веде лише bos-runner; коли торгує будь-яка стратегія (bos.live або settings.strat[id].live),
//    звичайний сигнал помічника нових угод не відкриває.
// Пауза на просадці: закриті угоди від dd_from просіли від піку на ddPausePct % депозиту → bot_pause (нових угод немає,
// відкриті супроводжуються); зняти паузу може лише власник («Відновити», bot_resume з 2FA). Входи, виходи й збої → bot_events.
// Запобіжники (guards.mjs, за замовчуванням вимкнені): серія збитків, різкий рух BTC — без нових входів (як пауза, але знімаються самі);
// ліміт входів на монету за добу, блок монети після збитків, стеля маржі — для помічника й усіх стратегій.
// Кілька ботів (account.mjs): у кожного користувача спершу ВСІ боти ведуть відкриті угоди, потім по черзі шукають входи;
// рахунок біржі один, тож є спільні ліміти, а монету тримає лише один бот. deps.forBot(рядок) — читання й запис одного бота.
import { decide, normalizeBot, newLink, pnlUsd, ddLimitHit, drawdownUsd, closeFully } from './core.mjs';
import { marketRows, bybitWindow } from './market.mjs';
import { bosJob, SCAN_MS } from './bos-runner.mjs';
import { queues, deadline, accountGate, refusal } from './account.mjs';
import { guardState, guardsOn, btcMovePct, tpShort } from './guards.mjs';
import { toColumns } from './bos-live.mjs';

export const OPENING_TIMEOUT_MS = 120e3;
// Оренда користувача на запуск: довша за найдовший запуск функції; прострочена звільняється сама (міграція *_bot_run_lock.sql)
export const LOCK_MS = 180e3;
const short = e => (e && e.message ? String(e.message).slice(0, 200) : 'error');
const filled = f => f && f.qty > 0 && /fill/i.test(String(f.status || ''));
const hasStrat = t => !!t.strategy;
const roundTick = (v, tick) => (tick > 0 ? Math.round(v / tick) * tick : v);
const SYM_HEAD = /^([A-Z0-9]{2,20}USDT): /;

// Записати події в журнал (deps.addEvents необовʼязковий); збій журналу не зупиняє торгівлю
async function emit(deps, uid, list) {
    if (!deps.addEvents || !list.length) return;
    try { await deps.addEvents(uid, list.map(e => ({ ...e, text: String(e.text).slice(0, 500) }))); }
    catch (e) { console.error('bot events failed:', short(e)); }
}
const asEvents = lines => lines.map(text => { const m = SYM_HEAD.exec(text); return { kind: 'trade', symbol: m ? m[1] : null, text }; });

export async function runAll(deps) {
    const users = queues(await deps.listUsers(), deps.now());
    const out = [];
    for (const bots of users) {
        const uid = bots[0].user_id;
        // Запуски розкладу можуть накластися: користувача обробляє лише той, хто взяв оренду.
        // Не вдалося взяти (зайнято або помилка бази) — пропускаємо: у сумніві нічого не торгуємо.
        let locked = false;
        try { locked = await deps.lockUser(uid, LOCK_MS); }
        catch (e) { console.error('bot lock failed:', short(e)); out.push({ uid, skipped: 'lock' }); continue; }
        if (!locked) { out.push({ uid, skipped: 'busy' }); continue; }
        try { out.push(...await runBots(bots, deps)); }
        finally {
            try { await deps.unlockUser(uid); } catch (e) { console.error('bot unlock failed:', short(e)); /* звільниться сама через LOCK_MS */ }
        }
    }
    return out;
}

// Боти одного користувача: спершу всі ведуть відкриті угоди, потім кожен шукає вхід. Збій одного бота інших не зупиняє.
async function runBots(bots, deps) {
    const end = deps.now() + SCAN_MS, out = [], jobs = [], candles = new Map();
    const failed = async (u, d, e, job) => {
        console.error('bot user failed:', short(e));
        out.push({ uid: u.user_id, error: true });
        try { await d.setStatus(u.user_id, 'Помилка запуску: ' + short(e)); } catch { /* журнал не критичний */ }
        await emit(d, u.user_id, [...(job ? [...job.events, ...asEvents(job.log)] : []), { kind: 'error', symbol: null, text: 'Помилка запуску: ' + short(e) }]);
    };
    for (const u of bots) {
        const d = deps.forBot ? { ...deps, ...deps.forBot(u) } : deps;
        try { jobs.push({ u, d, job: await startBot(u, d, { bots, candles }) }); } catch (e) { await failed(u, d, e, null); }
    }
    for (const [i, { u, d, job }] of jobs.entries()) {
        try { out.push(await job.enter(jobs.length > 1 ? deadline(deps.now(), end, jobs.length - i) : undefined)); } catch (e) { await failed(u, d, e, job); }
    }
    return out;
}

// Один бот від початку до кінця
export async function runUser(u, deps) { return (await startBot(u, deps, { bots: [u], candles: new Map() })).enter(); }

// Супровід відкритих угод. Повертає { log, events, enter(until) }: enter шукає входи (до часу until), пише журнал і стан.
async function startBot(u, deps, shared) {
    const { A, Metrics } = deps;
    const uid = u.user_id;
    const s = normalizeBot(u.settings, A);
    const now = deps.now();
    // Угоди іншої біржі (її змінили в налаштуваннях) не чіпаємо: на цій біржі їх немає, і «позиції немає» було б неправдою
    const here = t => !t.exchange || t.exchange === s.exchange;
    const all = await deps.openTrades(uid), away = all.filter(t => !here(t));
    let trades = all.filter(here);

    const keys = await deps.secretsFor(uid, s.exchange);
    if (!keys || keys.status !== 'active') {
        await deps.setStatus(uid, `Немає перевіреного ключа ${s.exchange === 'bybit' ? 'Bybit Demo' : 'Binance Testnet'}: додайте й перевірте його у «Торгівлі».`);
        return { log: [], events: [], enter: async () => ({ uid, skipped: 'keys' }) };
    }
    const ex = deps.makeExchange(s.exchange, keys.key, keys.secret);
    const log = [], events = [];
    const paused = await checkPause(u, s, deps, events);
    const guard = await guardsFor(uid, s, deps, now);
    if (guard.event) events.push({ kind: 'pause', symbol: null, text: guard.event });
    const stop = paused || guard.block;
    const gate = stop ? { ...s, enabled: false } : s;        // на паузі — як вимкнений: нових угод немає, відкриті ведемо

    // 2) незавершені входи: лише читаємо стан ордера за ідентифікатором
    for (const t of trades.filter(t => t.status === 'opening')) {
        const f = await ex.byLink(t.symbol, t.link);
        if (filled(f)) { await deps.updateTrade(t.id, { status: 'open', entry: f.price || t.entry, qty: f.qty, opened_at: new Date(now).toISOString() }); log.push(`${t.symbol}: вхід підтверджено`); }
        else if (now - Date.parse(t.created_at) > OPENING_TIMEOUT_MS) { await deps.updateTrade(t.id, { status: 'failed', note: 'ордер не знайдено на біржі' }); log.push(`${t.symbol}: вхід не відбувся`); }
    }
    trades = (await deps.openTrades(uid)).filter(here);
    const stratSyms = trades.filter(hasStrat).map(t => t.symbol);
    trades = trades.filter(t => !hasStrat(t));
    const pending = trades.filter(t => t.status === 'opening');
    const open = trades.filter(t => t.status === 'open');

    // 3) звірка з біржею
    const positions = (await ex.positions()).filter(p => p.amt !== 0);
    const withPos = new Set(positions.map(p => p.symbol));
    const symbols = [...new Set([...s.symbols, ...open.map(t => t.symbol)])];
    const { rows, errors } = await marketRows(s.exchange, symbols, deps.fetchJson, Metrics);
    const live = [];
    for (const t of open) {
        if (withPos.has(t.symbol)) { live.push(t); continue; }
        const px = rows[t.symbol] ? rows[t.symbol].price : null;
        await deps.updateTrade(t.id, { status: 'closed', reason: t.close_req ? 'manual' : 'external', exit: px, pnl: px ? pnlUsd(t, px) : null, closed_at: new Date(now).toISOString() });
        log.push(`${t.symbol}: позиції на біржі вже немає (закрито стопом біржі або вручну)`);
    }
    const mine = new Set([...live, ...pending].map(t => t.symbol));
    const busySymbols = [...withPos].filter(x => !mine.has(x)).concat(pending.map(t => t.symbol), stratSyms);
    // «Закрити зараз» (bot_stop): угоди помічника; угоди стратегій закриває bos-runner
    for (const t of live.filter(t => t.close_req)) await closeAsked(t, { ex, deps, log, now, price: rows[t.symbol] && rows[t.symbol].price });
    const asked = live.filter(t => t.close_req).map(t => t.symbol), kept = live.filter(t => !t.close_req);
    const bosLive = !!(u.settings && u.settings.bos && u.settings.bos.live === true) || !!(deps.SC && deps.SC.liveList(u.settings && u.settings.strat).length);

    // 4) рішення (коли торгує «Злам структури», помічник лише супроводжує свої відкриті угоди)
    const dec = decide({
        settings: bosLive ? { ...gate, enabled: false } : gate, rows, trades: kept, busySymbols: busySymbols.concat(asked),
        closedToday: await deps.closedToday(uid), lastOpenAt: await deps.lastOpenAt(uid), now,
        coinBlock: guard.coinBlock, marginLeft: guard.marginLeft
    }, A);
    const actions = dec.actions, notes = stop ? [stop] : bosLive ? [] : [...dec.notes];

    for (const a of actions.filter(a => a.type === 'close')) {
        const t = live.find(x => x.symbol === a.symbol);
        try {
            const f = await deps.closePosition(ex, a.symbol, newLink(deps.rand));
            const exit = (f && f.price) || (rows[a.symbol] && rows[a.symbol].price) || null;
            await deps.updateTrade(t.id, { status: 'closed', reason: a.reason, exit, pnl: exit ? pnlUsd(t, exit) : null, closed_at: new Date(now).toISOString() });
            log.push(`${a.symbol}: закрито (${a.reason === 'sl' ? 'стоп' : a.reason === 'tp' ? 'тейк' : 'час'})`);
        } catch (e) { log.push(`${a.symbol}: не вдалося закрити: ${short(e)}`); }
    }

    if (away.length) notes.push(`${away.map(t => t.symbol).join(', ')}: угоди відкрито на іншій біржі. Поверніть її в налаштуваннях бота, щоб він їх вів і закривав.`);
    let bos = null;
    if (deps.B && deps.BC) {
        try { bos = await bosJob(u, deps, { ex, s: gate, paused: !!stop, positions, log, notes, events, guard, candles: shared.candles }); }
        catch (e) { log.push('«Злам структури»: збій запуску: ' + short(e)); }
    }
    return { log, events, enter };

    async function enter(until) {
        const acc = await accountNow();
        await tryOpen(actions.find(a => a.type === 'open'), acc);
        // 6) стратегії: «Злам структури» і каталог
        if (bos) {
            try { await bos.enter(acc, until); }
            catch (e) { log.push('«Злам структури»: збій запуску: ' + short(e)); }
        }
        await emit(deps, uid, [...events, ...asEvents(log)]);
        await deps.setStatus(uid, [...log, ...notes, ...errors.map(x => 'Дані: ' + x)].join(' · ').slice(0, 1000) || 'Без змін.');
        return { uid, actions: actions.length, log };
    }

    // Спільні ліміти й монети інших ботів — саме перед пошуком: попередній бот міг щойно ввійти. Не прочитано — нових входів немає
    async function accountNow() {
        if (!gate.enabled || !deps.accountState) return { block: null, holder: () => null };
        try { return accountGate(u, shared.bots.map(b => ({ bot_id: b.bot_id, name: b.name, ...normalizeBot(b.settings, A) })), await deps.accountState(uid), s.exchange); }
        catch (e) {
            console.error('bot account failed:', short(e));
            return { block: { code: 'account', text: 'Спільні ліміти не перевірено (угоди не прочитано): нових входів немає цього запуску.' }, holder: () => null };
        }
    }

    // 5) щонайбільше один вхід помічника за запуск
    async function tryOpen(o, acc) {
        if (!o) { if (acc.block && !bosLive) notes.push(acc.block.text); return; }
        if (acc.block) { notes.push(acc.block.text); return; }
        if (acc.holder(o.symbol)) { notes.push(`${o.symbol}: сигнал пропущено — монету тримає ${acc.holder(o.symbol)}.`); return; }
        const short_ = tpShort(s, rows[o.symbol].price, o.tp);
        if (short_) { notes.push(`${o.symbol}: сигнал пропущено — ${short_}.`); return; }
        const link = newLink(deps.rand);
        let id = null;
        try { id = await deps.insertTrade({ user_id: uid, exchange: s.exchange, symbol: o.symbol, side: o.side, notional: o.notional, lev: o.lev, sl: o.sl, tp: o.tp, entry: rows[o.symbol].price, link, status: 'opening' }); }
        catch (e) { const no = refusal(e); if (!no) throw e; notes.push(no.code === 'off' ? 'Бота щойно зупинено: нових угод немає.' : `${o.symbol}: входу немає — ${no.text}.`); }
        if (id !== null) try {
            const f = await deps.marketNotional(ex, o.symbol, o.side === 'long' ? 'BUY' : 'SELL', o.notional, o.lev, link);
            const entry = f.price || rows[o.symbol].price;
            await deps.updateTrade(id, { status: 'open', entry, qty: f.qty, opened_at: new Date(now).toISOString() });
            log.push(`${o.symbol}: вхід ${o.side === 'long' ? 'LONG' : 'SHORT'} на ${o.notional} USDT`);
            if (s.exchange === 'bybit' && ex.tradingStop) {
                try {
                    const F = await ex.filt(o.symbol);
                    await ex.tradingStop(o.symbol, { sl: roundTick(o.sl, F && F.tick), tp: roundTick(o.tp, F && F.tick) });
                } catch (e) { log.push(`${o.symbol}: стоп і тейк на біржі не встановлено (${short(e)}), бот закриє сам`); }
            }
        } catch (e) {
            // відмова біржі (expose) — входу точно немає; інше (мережа) — стан невідомий, з'ясуємо наступного разу за ідентифікатором
            if (e && e.expose === true) { await deps.updateTrade(id, { status: 'failed', note: short(e) }); log.push(`${o.symbol}: біржа відхилила вхід: ${short(e)}`); }
            else log.push(`${o.symbol}: відповідь біржі не отримано, перевірю наступного запуску`);
        }
    }
}

// Закрити угоду помічника на прохання власника; збій або залишок — повторимо наступного запуску
async function closeAsked(t, { ex, deps, log, now, price }) {
    try {
        const { f, left } = await closeFully(ex, deps, t.symbol);
        if (left) { log.push(`${t.symbol}: закрито не все (лишилось ${left}), повторю`); return; }
        const exit = (f && f.price) || price || null;
        await deps.updateTrade(t.id, { status: 'closed', reason: 'manual', exit, pnl: exit ? pnlUsd(t, exit) : null, closed_at: new Date(now).toISOString() });
        log.push(`${t.symbol}: закрито на ваше прохання`);
    } catch (e) { log.push(`${t.symbol}: не вдалося закрити (${short(e)}), повторю`); }
}

// Запобіжники на цей запуск. Угоди — за добу з лишком (ліміт на добу UTC, вікна до 24 год) і всі відкриті.
// BTC не прочитано → btcMove = null (guardState у сумніві не пускає нові входи).
async function guardsFor(uid, s, deps, now) {
    if (!guardsOn(s)) return guardState(s, [], now, 0);
    let trades;
    try { trades = deps.recentTrades ? await deps.recentTrades(uid, new Date(now - 26 * 3600e3).toISOString()) : []; }
    catch (e) {
        // угоди не прочитано: нових входів немає, але відкриті угоди цей запуск супроводжує як завжди
        console.error('bot guards failed:', short(e));
        return { ...guardState(s, [], now, 0), block: 'Запобіжники не перевірено (угоди не прочитано): нових входів немає цього запуску.', marginLeft: 0 };
    }
    let move = 0;
    if (s.btcMovePct > 0) {
        try { move = btcMovePct(toColumns(await bybitWindow('BTCUSDT', deps.fetchJson, 1), now).c, s.btcWinMin); }
        catch (e) { console.error('bot btc failed:', short(e)); move = null; }
    }
    return guardState(s, trades, now, move);
}

// Пауза на просадці. Повертає текст для статусу, якщо бот на паузі (уже був або щойно поставлено), інакше null.
async function checkPause(u, s, deps, events) {
    const st = u.settings || {};
    if (st._paused === true) return 'Бот на паузі через просадку: нових угод немає, доки ви не натиснете «Відновити».';
    if (!deps.closedSince || !st._ddFrom) return null;
    const closed = await deps.closedSince(u.user_id, st._ddFrom);
    if (!ddLimitHit(closed, s)) return null;
    const dd = drawdownUsd(closed);
    const note = `Просадка ${dd.toFixed(2)} USDT (≥ ${s.ddPausePct}% від ${s.deposit} USDT): бот на паузі.`;
    await deps.pauseBot(u.user_id, note);
    events.push({ kind: 'pause', symbol: null, text: note });
    return note + ' Нових угод немає, доки ви не натиснете «Відновити».';
}
