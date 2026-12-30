// Запобіжники серверного бота Scope (як у ботах-терміналах): спільні для помічника й усіх стратегій. Без мережі й бази.
// Тести: tests/bot-guards.test.mjs. Кожен запобіжник за замовчуванням вимкнений (0) — поведінка бота без них не змінюється.
//
// - coinDayMax: не більше N входів на одну монету за добу (UTC); невдалі входи (failed) не рахуються.
// - stopsN / stopsWinMin / stopsPauseMin: N збиткових угод за stopsWinMin хв → нових входів немає stopsPauseMin хв.
// - coinStopsN / coinBlockMin: N збиткових угод на монеті за coinBlockMin хв → монета заблокована.
// - btcMovePct / btcWinMin: BTC змінився на ≥ btcMovePct % за btcWinMin хв → нових входів немає; ціну BTC не прочитали → теж немає.
// - tpFeeX: тейк ближчий за tpFeeX повних комісій (FEE_PCT — вхід і вихід разом) → угоду пропускаємо: комісія з'їсть прибуток.
// - stratN / stratLoss: останні stratN угод стратегії разом у мінусі на stratLoss USDT і більше → ця стратегія на паузі, доки власник
//   не натисне «Відновити» (стан — bot_settings.strat_pause; перевіряє bos-runner.mjs). Решта стратегій торгує далі.
// - marginCap: усі відкриті угоди разом займають маржі (сума / плече) не більше marginCap USDT; угода DCA — увесь бюджет (plan.budget).

const MIN = 60e3;
export const GUARD_BOUNDS = {
    coinDayMax: [0, 20], stopsN: [0, 10], stopsWinMin: [5, 1440], stopsPauseMin: [5, 1440],
    coinStopsN: [0, 10], coinBlockMin: [5, 1440], btcMovePct: [0, 20], btcWinMin: [1, 240], marginCap: [0, 5000],
    tpFeeX: [0, 20], stratN: [0, 100], stratLoss: [0, 1000]
};
export const GUARD_DEFAULTS = {
    coinDayMax: 0, stopsN: 0, stopsWinMin: 60, stopsPauseMin: 60,
    coinStopsN: 0, coinBlockMin: 240, btcMovePct: 0, btcWinMin: 15, marginCap: 0,
    tpFeeX: 0, stratN: 0, stratLoss: 2
};
const INT = new Set(['coinDayMax', 'stopsN', 'stopsWinMin', 'stopsPauseMin', 'coinStopsN', 'coinBlockMin', 'btcWinMin', 'stratN']);
export const FEE_PCT = 0.11;      // комісія входу й виходу за ринком на Bybit, % від суми угоди
const STRAT_MIN = 5;              // за меншою кількістю угод стратегію не судимо
// Скільки після збитку, що запустив паузу, ще писати подію в журнал (запуск раз на хвилину → рівно один запуск)
const EVENT_MS = 90e3;

const num = v => (typeof v === 'number' && Number.isFinite(v) ? v : typeof v === 'string' && v.trim() !== '' && Number.isFinite(+v) ? +v : null);

export function normalizeGuards(raw) {
    const o = raw && typeof raw === 'object' ? raw : {};
    const out = {};
    for (const [k, [lo, hi]] of Object.entries(GUARD_BOUNDS)) {
        const v = num(o[k]);
        let x = v === null ? GUARD_DEFAULTS[k] : Math.min(hi, Math.max(lo, v));
        if (INT.has(k)) x = Math.round(x);
        out[k] = x;
    }
    if (out.stratN > 0) out.stratN = Math.max(STRAT_MIN, out.stratN);
    return out;
}

export const guardsOn = g => g.coinDayMax > 0 || g.stopsN > 0 || g.coinStopsN > 0 || g.btcMovePct > 0 || g.marginCap > 0;

// Зміна ціни BTC, % за останні win хвилин (closes — хвилинні закриття, останнє — найновіше) або null
export function btcMovePct(closes, win) {
    const n = closes ? closes.length : 0;
    if (n <= win || !(closes[n - 1 - win] > 0)) return null;
    return (closes[n - 1] - closes[n - 1 - win]) / closes[n - 1 - win] * 100;
}

// Тейк замалий для комісій? Текст причини або null (вимкнено, тейка немає або його досить)
export function tpShort(g, price, target) {
    if (!(g.tpFeeX > 0) || !(price > 0) || !(target > 0) || !Number.isFinite(target)) return null;
    const far = Math.abs(target - price) / price * 100, need = g.tpFeeX * FEE_PCT;
    return far < need ? `тейк ${far.toFixed(2)} % замалий для комісій (треба від ${need.toFixed(2)} %)` : null;
}

// Стратегія програє? trades — її останні закриті угоди з результатом (не більше stratN). Текст для паузи або null
export function stratLosing(g, trades) {
    if (!(g.stratN > 0) || trades.length < g.stratN) return null;
    const sum = trades.reduce((a, t) => a + (num(t.pnl) || 0), 0);
    if (!(sum < 0) || sum > -g.stratLoss) return null;
    return `останні ${trades.length} ${plural(trades.length, 'угода', 'угоди', 'угод')} разом дали ${sum.toFixed(2)} USDT (межа −${g.stratLoss})`;
}

const lossesOf = trades => trades.filter(t => t.status === 'closed' && t.closed_at && (num(t.pnl) || 0) < 0)
    .map(t => ({ sym: t.symbol, at: Date.parse(t.closed_at) })).filter(x => Number.isFinite(x.at)).sort((a, b) => a.at - b.at);

// Кінець паузи після серії збитків (мс) і збиток, що її запустив
function seriesPause(g, losses) {
    let until = -Infinity, trigger = null;
    const win = [];
    for (const x of losses) {
        win.push(x.at);
        while (win.length && win[0] < x.at - g.stopsWinMin * MIN) win.shift();
        if (win.length >= g.stopsN) { until = x.at + g.stopsPauseMin * MIN; trigger = x.at; win.length = 0; }
    }
    return { until, trigger };
}

// Маржа відкритої угоди: для усереднення — увесь бюджет із докупівлями, інакше сума входу; поділена на плече
const marginOf = t => {
    const budget = t.plan && t.plan.kind === 'dca' ? num(t.plan.budget) : null;
    return ((budget !== null && budget > 0 ? budget : num(t.notional)) || 0) / Math.max(1, num(t.lev) || 1);
};

const plural = (n, one, few, many) => { const a = n % 10, b = n % 100; return a === 1 && b !== 11 ? one : a >= 2 && a <= 4 && (b < 12 || b > 14) ? few : many; };

// Стан запобіжників на цей запуск.
// trades — угоди бота (усі стратегії) за останню добу з лишком і всі відкриті: { symbol, status, pnl, notional, lev, created_at, closed_at }.
// btcMove — зміна BTC, % за btcWinMin (null — не прочитано).
// Повертає { block: текст | null (нових входів немає), event: текст | null (для журналу), coinBlock(sym) → текст | null, marginLeft }.
export function guardState(g, trades, nowMs, btcMove) {
    const list = Array.isArray(trades) ? trades : [];
    const losses = lossesOf(list);
    let block = null, event = null;

    if (g.stopsN > 0) {
        const { until, trigger } = seriesPause(g, losses);
        if (until > nowMs) {
            const left = Math.ceil((until - nowMs) / MIN);
            block = `${g.stopsN} ${plural(g.stopsN, 'збиткова угода', 'збиткові угоди', 'збиткових угод')} за ${g.stopsWinMin} хв: нових входів немає ще ${left} хв.`;
            if (nowMs - trigger < EVENT_MS) event = `Пауза після серії збитків: ${g.stopsN} за ${g.stopsWinMin} хв — без нових входів ${g.stopsPauseMin} хв.`;
        }
    }
    if (!block && g.btcMovePct > 0) {
        if (btcMove === null || btcMove === undefined || !Number.isFinite(btcMove)) block = 'Ціну BTC не прочитано: запобіжник «Різкий рух BTC» не пускає нові входи.';
        else if (Math.abs(btcMove) >= g.btcMovePct) block = `BTC ${btcMove > 0 ? '+' : ''}${btcMove.toFixed(2)} % за ${g.btcWinMin} хв (поріг ${g.btcMovePct} %): нових входів немає, поки ринок не заспокоїться.`;
    }

    const dayStart = new Date(nowMs); dayStart.setUTCHours(0, 0, 0, 0);
    const today = new Map();
    for (const t of list) {
        if (t.status === 'failed' || !(Date.parse(t.created_at) >= dayStart.getTime())) continue;
        today.set(t.symbol, (today.get(t.symbol) || 0) + 1);
    }
    const coinBlock = sym => {
        if (g.coinDayMax > 0 && (today.get(sym) || 0) >= g.coinDayMax) {
            const n = today.get(sym);
            return `уже ${n} ${plural(n, 'вхід', 'входи', 'входів')} сьогодні (ліміт ${g.coinDayMax})`;
        }
        if (g.coinStopsN > 0) {
            const n = losses.filter(x => x.sym === sym && x.at > nowMs - g.coinBlockMin * MIN).length;
            if (n >= g.coinStopsN) return `${n} ${plural(n, 'збиток', 'збитки', 'збитків')} за ${g.coinBlockMin} хв — монету заблоковано`;
        }
        return null;
    };

    let marginLeft = Infinity;
    if (g.marginCap > 0) {
        const used = list.filter(t => t.status === 'open' || t.status === 'opening')
            .reduce((a, t) => a + marginOf(t), 0);
        marginLeft = Math.max(0, g.marginCap - used);
    }
    return { block, event, coinBlock, marginLeft };
}
