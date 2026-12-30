// Один запуск серверного збирача ринку (раз на хвилину): плотності й формації 40 найліквідніших монет Bybit, поки сторінку закрито.
// Лише публічні дані, нічого не торгує. Пошук плотностей — density.js, формацій — formations.js (ті самі, що на сторінці).
// Мережа й база передаються через d, тож запуск тестується без Deno: tests/market-server.test.mjs.
import { HOSTS, parseBybitTickers, parseBybitKlines, bybitBook } from './market.mjs';
import { HISTORY_COINS, historyRow } from './history.mjs';
import { mexcSizes, mexcBooks } from './mexc.mjs';

export const COINS = 40;                    // без акцій, індексів і сировини (TRADFI)
export const START_DELAY_MS = 20000;        // бот і алерти стартують на нульовій секунді й ходять до Bybit тією ж адресою: пропускаємо їх уперед
export const REQUEST_GAP_MS = 100;          // не частіше 10 запитів на секунду
export const CANDLES = 130;                 // горизонт сигналу — 60 свічок, похилі лінії дивляться на 2 × 60
export const BOOK_LIMIT = 500;              // Bybit linear: найбільше рівнів на бік
export const WALL_OPTS = { minUsd: 100000, minRatio: 8, maxDistPct: 5, perSide: 5 };
export const MEXC_OPTS = { ...WALL_OPTS, minUsd: 50000, perSide: 3 };
export const GAP_MS = 10 * 60000;           // збирач мовчав довше — скільки стоять старі заявки, вже невідомо
export const WALL_KEEP_MS = 3 * 60000;      // книга монети не відповіла: її заявки показуємо ще 3 хв
const CONCURRENCY = 8;
const MIN = 60000;
const USDT = /^[A-Z0-9]{1,20}USDT$/;
const ALSO_SKIP = ['SPCXUSDT'];            // акції SpaceX: у TRADFI (список за контрактами Binance) їх немає

const round = (v, digits) => Number(v.toPrecision(digits));
const result = j => { if (!j || j.retCode !== 0 || !j.result) throw new Error((j && j.retMsg) || 'порожня відповідь'); return j.result; };

// Запити до Bybit по одному на REQUEST_GAP_MS. Щойно Bybit каже «забагато запитів», решту цього запуску пропускаємо:
// ліміт спільний із торговим ботом, а збирач може почекати хвилину.
function pacedApi(d, report) {
    let next = 0;
    return async query => {
        const at = Math.max(d.now(), next);
        next = at + REQUEST_GAP_MS;
        if (at > d.now()) await d.sleep(at - d.now());
        if (report.limited) throw new Error('ліміт Bybit, пропущено');
        try { return result(await d.fetchJson(`${HOSTS.bybit}/v5/market/${query}`)); }
        catch (e) { if (/too many visits|rate limit|HTTP (403|429)/i.test(String(e && e.message))) report.limited = true; throw e; }
    };
}

// Задачі з обмеженою кількістю одночасних запитів; помилка однієї монети не зупиняє інших
async function pool(items, errors, fn) {
    const out = new Map();
    let i = 0;
    const worker = async () => {
        while (i < items.length) {
            const item = items[i++];
            try { out.set(item, await fn(item)); } catch (e) { errors.push(`${item}: ${String((e && e.message) || 'помилка').slice(0, 80)}`); }
        }
    };
    await Promise.all(Array.from({ length: Math.min(CONCURRENCY, items.length) }, worker));
    return out;
}

// ---------- плотності ----------
const keyOf = w => `${w.symbol}|${w.side}|${w.price}`;

// Заявки з минулого запуску; після довгої перерви починаємо заново, щоб не вигадувати, скільки заявка стоїть
export function previousWalls(saved, now) {
    if (!saved || !Array.isArray(saved.walls) || !(now - saved.at <= GAP_MS)) return { walls: new Map(), since: now };
    return { walls: new Map(saved.walls.map(w => [keyOf(w), w])), since: saved.since || now };
}

export function wallsStep(D, saved, books, tickers, now, opts = WALL_OPTS) {
    const prev = previousWalls(saved, now), volume = new Map(tickers.map(t => [t.symbol, t.vol24]));
    let walls = prev.walls;
    const cover = {};
    for (const [symbol, book] of books) {
        walls = D.track(walls, symbol, D.detect(book, opts), now);
        const c = D.coverage(book);
        cover[symbol] = [round(c.bidPct, 3), round(c.askPct, 3)];
    }
    const list = [...walls.values()].filter(w => volume.has(w.symbol) && now - w.seenAt <= WALL_KEEP_MS).map(w => {
        const eat = D.eatMinutes(w.usd, (volume.get(w.symbol) || 0) / 1440);
        return { symbol: w.symbol, side: w.side, price: w.price, qty: w.qty, usd: Math.round(w.usd), ratio: round(w.ratio, 3), distPct: round(w.distPct, 3),
            eatMin: eat === null ? null : round(eat, 3), firstSeen: w.firstSeen, seenAt: w.seenAt };
    });
    return { at: now, since: prev.since, coins: books.size, cover, walls: list };
}

// ---------- формації ----------
// Стилі, у яких відтоді, як їх рахували, закрилась нова свічка: 1m — щохвилини, 5m і 15m — раз на свою свічку
export function dueStyles(F, slots, now) {
    return Object.keys(F.STYLES).filter(s => Math.floor(now / (F.STYLES[s].tf * MIN)) > ((slots && slots[s]) || 0));
}

// Лише закриті свічки + копія останньої на місці тієї, що формується: детектор завжди відкидає останню
export function closedOnly(candles, tf, now) {
    return candles.filter(c => c.time + tf * MIN <= now);
}

export function formStep(F, style, saved, candlesBy, top, wallsBy, now) {
    const tf = F.STYLES[style].tf, fresh = [], known = new Set(saved.map(s => s.id));
    for (const symbol of top) {
        const cs = candlesBy.get(symbol);
        if (!cs || !cs.length || now - (cs[cs.length - 1].time + tf * MIN) >= tf * MIN) continue;    // остання свічка не свіжа — не аналізуємо
        fresh.push(...F.detect(symbol, [...cs, cs[cs.length - 1]], { style, walls: wallsBy.get(symbol) || [] }));
    }
    const added = F.addSignals({ signals: saved }, fresh).signals.filter(s => !known.has(s.id));
    const closed = [];
    for (const s of saved) {
        if (s.status !== 'open') continue;
        const cs = candlesBy.get(s.symbol);
        if (!cs && now - s.time < 2 * F.P.horizonMs * tf) continue;      // свічок зараз немає — спробуємо наступного разу
        const res = F.evaluate(s, cs || [], now);
        if (res.status !== 'open') closed.push({ ...s, ...res });
    }
    return { added, closed };
}

const toRow = (s, style) => ({ id: s.id, symbol: s.symbol, type: s.type, side: s.side, style, t: s.time, entry: s.entry, stop: s.stop, take: s.take,
    status: s.status, r: s.r, closed_t: s.closedAt || null });
const fromRow = r => ({ id: r.id, symbol: r.symbol, type: r.type, side: r.side, style: r.style, time: +r.t, entry: +r.entry, stop: +r.stop, take: +r.take, status: r.status, r: r.r });

async function runStyle(d, api, style, tickers, walls, now, report) {
    const F = d.Formations, tf = F.STYLES[style].tf;
    const saved = (await d.openSignals(style, now - F.P.cooldownMs * tf)).map(fromRow).sort((a, b) => a.time - b.time);
    const top = tickers.map(t => t.symbol);
    const symbols = [...new Set([...top, ...saved.filter(s => s.status === 'open').map(s => s.symbol)])];
    const candles = await pool(symbols, report.errors, async s =>
        closedOnly(parseBybitKlines(await api(`kline?category=linear&symbol=${s}&interval=${tf}&limit=${CANDLES}`)), tf, now));
    const wallsBy = new Map();
    for (const w of walls) wallsBy.set(w.symbol, [...(wallsBy.get(w.symbol) || []), { ...w, ageMs: now - w.firstSeen, updatedAt: w.seenAt }]);
    const step = formStep(F, style, saved, candles, top, wallsBy, now);
    if (step.added.length) await d.addSignals(step.added.map(s => toRow(s, style)));
    if (step.closed.length) await d.closeSignals(step.closed.map(s => toRow(s, style)));
    report.added += step.added.length; report.closed += step.closed.length;
    return candles.size > 0 && !report.limited;
}

// Історія стакана: збій не заважає плотностям і формаціям
async function saveHistory(d, books, now, report) {
    try {
        const x = historyRow(d.Density, books, await d.getFact('bhist'), Math.floor(now / MIN));
        if (!Object.keys(x.row.d).length) return;
        await d.addBook(x.row); await d.setFact('bhist', x.state);
        report.history = Object.keys(x.row.d).length;
    } catch (e) { report.errors.push(`історія стакана: ${String((e && e.message) || e).slice(0, 120)}`); }
}

async function runMexc(d, tickers, now, report) {
    try {
        const saved = await d.getFact('mexcsz'), sz = await mexcSizes(d, saved, now);
        if (sz !== saved) await d.setFact('mexcsz', sz);
        const books = await mexcBooks(d, tickers.map(t => t.symbol), sz.sizes, report.errors);
        report.mexc = books.size;
        // обсяг монети на MEXC інший, ніж на Bybit, тож «розʼїдання» не рахуємо
        if (books.size) await d.setFact('mexc', wallsStep(d.Density, await d.getFact('mexc'), books, tickers.map(t => ({ ...t, vol24: 0 })), now, MEXC_OPTS));
    } catch (e) { report.errors.push(`MEXC: ${String((e && e.message) || e).slice(0, 120)}`); }
}

export async function runMarket(d) {
    await d.sleep(START_DELAY_MS);
    const now = d.now(), report = { limited: false, coins: 0, walls: 0, styles: [], added: 0, closed: 0, history: 0, mexc: 0, errors: [] };
    const api = pacedApi(d, report), skip = new Set([...d.TRADFI, ...ALSO_SKIP]);
    const tickers = parseBybitTickers(await api('tickers?category=linear')).filter(t => USDT.test(t.symbol) && !skip.has(t.symbol)).slice(0, COINS);
    if (!tickers.length) throw new Error('Bybit не дав списку монет');
    report.coins = tickers.length;

    const mexc = runMexc(d, tickers, now, report);                        // паралельно: інша біржа, свій ліміт
    const books = await pool([...new Set([...tickers.map(t => t.symbol), ...HISTORY_COINS])], report.errors, async s => {
        const book = d.Density.parseBook(bybitBook(await api(`orderbook?category=linear&symbol=${s}&limit=${BOOK_LIMIT}`)));
        if (!book) throw new Error('стакан порожній');
        return book;
    });
    const listed = new Map([...books].filter(([s]) => tickers.some(t => t.symbol === s)));
    const dens = wallsStep(d.Density, await d.getFact('dens'), listed, tickers, now);
    await d.setFact('dens', dens);
    report.walls = dens.walls.length;
    await saveHistory(d, books, now, report);

    const slots = { ...((await d.getFact('fslots')) || {}) };
    for (const style of dueStyles(d.Formations, slots, now)) {
        try {
            if (await runStyle(d, api, style, tickers, dens.walls, now, report)) { slots[style] = Math.floor(now / (d.Formations.STYLES[style].tf * MIN)); report.styles.push(style); }
        } catch (e) { report.errors.push(`${style}: ${String((e && e.message) || e).slice(0, 120)}`); }
    }
    await d.setFact('fslots', { ...slots, since: slots.since || now });
    if (report.styles.includes('mid')) await d.refreshStats();            // статистика — раз на 5 хв
    await mexc;
    return report;
}
