// Історія хвилинних свічок для tools/formations-backtest.mjs: Binance Spot, публічний data-api.binance.vision (без ключів).
// Спот, а не ф'ючерси: архів ф'ючерсів доступний не з кожної мережі, а форма хвилинних свічок у ліквідних монет та сама.
// Запуск: node tools/formations-download.mjs <тека> <від YYYY-MM-DD> <до YYYY-MM-DD, не включно> [монет, типово 30]
// Вихід: <тека>/<SYM>.json — рядки [хвилина, open, high, low, close, обсяг у $]. Монети — найбільші за обсягом сьогодні, без стейблкоїнів і акцій.
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';

const { TRADFI } = createRequire(import.meta.url)('../js/trade/bos-config.js');

const BASE = 'https://data-api.binance.vision/api/v3/';
const MIN = 60000, PAGE = 1000, WORKERS = 8, TRIES = 4;
const SKIP = /^(USDC|FDUSD|TUSD|USDP|DAI|EUR|EURI|AEUR|USD1|USDE|BFUSD|XUSD|RLUSD|USDS|PAXG|XAUT|WBTC|WBETH|BNSOL|U)USDT$/;

async function get(q) {
    for (let k = 1; ; k++) {
        try {
            const r = await fetch(BASE + q);
            if (r.ok) return await r.json();
            throw new Error('HTTP ' + r.status);
        } catch (e) {
            if (k >= TRIES) throw new Error(`${q}: ${e.message}`);
            await new Promise(res => setTimeout(res, 1000 * 2 ** k));
        }
    }
}

// Токенізовані акції на споті мають літеру B у кінці (NVDAB): це не крипта, їх пропускаємо
const isStock = s => TRADFI.includes(s) || TRADFI.includes(s.replace(/BUSDT$/, 'USDT'));

const [dir, a, b, count = '30'] = process.argv.slice(2);
const from = Date.parse(a + 'T00:00:00Z'), to = Date.parse(b + 'T00:00:00Z');
if (!dir || !(to > from)) { console.error('Запуск: node tools/formations-download.mjs <тека> <від> <до> [монет]'); process.exit(1); }
fs.mkdirSync(dir, { recursive: true });
const syms = (await get('ticker/24hr')).filter(t => /^[A-Z0-9]+USDT$/.test(t.symbol) && !SKIP.test(t.symbol) && !isStock(t.symbol) && Number(t.count) > 0)
    .sort((x, y) => y.quoteVolume - x.quoteVolume).slice(0, Number(count)).map(t => t.symbol);
const parts = Object.fromEntries(syms.map(s => [s, []]));
const jobs = syms.flatMap(s => { const out = []; for (let t = from; t < to; t += PAGE * MIN) out.push([s, t]); return out; });
let next = 0;
await Promise.all(Array.from({ length: WORKERS }, async () => {
    while (next < jobs.length) {
        const [s, t] = jobs[next++];
        const rows = await get(`klines?symbol=${s}&interval=1m&startTime=${t}&endTime=${Math.min(to, t + PAGE * MIN) - 1}&limit=${PAGE}`);
        parts[s].push(...rows.map(k => [k[0] / MIN, +k[1], +k[2], +k[3], +k[4], +k[7]]));
    }
}));
for (const s of syms) {
    const rows = parts[s].sort((x, y) => x[0] - y[0]);
    fs.writeFileSync(path.join(dir, s + '.json'), JSON.stringify(rows));
    console.log(s, rows.length);
}
