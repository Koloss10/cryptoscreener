// Перевірка формацій (js/formations/formations.js) на історії хвилинних свічок із tools/formations-download.mjs.
// Та сама логіка, що на сторінці: пошук на закритій свічці, пауза між однаковими сигналами, тейк 2R, стоп першим, вихід за часом.
// Запуск: node tools/formations-backtest.mjs <тека> <дата, з якої починається свіжий період, YYYY-MM-DD>
// TYPES=trend,knife — інші формації (типово експериментальні; bounce без історії стаканів перевірити не можна).
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { Worker, isMainThread, parentPort, workerData } from 'node:worker_threads';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const F = require('../js/formations/formations.js');
const Metrics = require('../js/shell/metrics.js');

const MIN = 60000;
const PAGE_CANDLES = 480;           // стільки хвилинних свічок тримає сторінка
const TYPES = process.env.TYPES ? process.env.TYPES.split(',') : F.EXPERIMENTAL;

const load = file => JSON.parse(fs.readFileSync(file, 'utf8')).map(([m, open, high, low, close, quote]) => ({ time: m * MIN, open, high, low, close, vol: quote / close, quote }));

// Угоди однієї монети: { type, style, side, time, net } — net у R після комісії
export function runCandles(symbol, candles, types = TYPES) {
    const out = [];
    for (const [style, st] of Object.entries(F.STYLES)) {
        const cs = st.tf === 1 ? candles : Metrics.aggregate(candles, st.tf);
        const size = Math.min(Math.floor(PAGE_CANDLES / st.tf), 2 * st.lookback + 40);
        const horizon = F.P.horizonMs / MIN + 3, last = {};
        for (let i = st.minHistory + 1; i < cs.length; i++) {
            // cs[i] — свічка, що формується; детектор її відкидає
            for (const s of F.detect(symbol, cs.slice(Math.max(0, i + 1 - size), i + 1), { walls: [], style, types })) {
                const key = s.type + s.side;
                if (last[key] !== undefined && s.time - last[key] < F.P.cooldownMs * st.tf) continue;
                last[key] = s.time;
                const res = F.evaluate(s, cs.slice(i, i + horizon), Number.MAX_SAFE_INTEGER);
                if (typeof res.r !== 'number') continue;
                out.push({ type: s.type, style, side: s.side, time: s.time, status: res.status, net: res.r - F.P.feePct / (Math.abs(s.entry - s.stop) / s.entry * 100) });
            }
        }
    }
    return out;
}

// n, частка тейків серед тейків і стопів, середній чистий R і його похибка (одне стандартне відхилення середнього)
export function summary(trades) {
    const n = trades.length;
    if (!n) return { n, win: null, avg: null, err: null, pf: null };
    const avg = trades.reduce((s, t) => s + t.net, 0) / n;
    const sd = Math.sqrt(trades.reduce((s, t) => s + (t.net - avg) ** 2, 0) / Math.max(1, n - 1));
    const wins = trades.filter(t => t.status === 'win').length, losses = trades.filter(t => t.status === 'loss').length;
    const plus = trades.reduce((s, t) => s + Math.max(0, t.net), 0), minus = trades.reduce((s, t) => s - Math.min(0, t.net), 0);
    return { n, win: wins + losses ? wins / (wins + losses) * 100 : null, avg, err: sd / Math.sqrt(n), pf: minus ? plus / minus : null };
}

if (isMainThread && process.argv[1] && import.meta.url.endsWith(path.basename(process.argv[1]))) {
    const [dir, freshDay] = process.argv.slice(2), fresh = Date.parse(freshDay + 'T00:00:00Z');
    if (!dir || !Number.isFinite(fresh)) { console.error('Запуск: node tools/formations-backtest.mjs <тека> <початок свіжого періоду>'); process.exit(1); }
    const files = fs.readdirSync(dir).filter(f => f.endsWith('.json')).map(f => path.join(dir, f));
    const all = [];
    let next = 0;
    await Promise.all(Array.from({ length: Math.min(os.cpus().length, files.length) }, () => new Promise((resolve, reject) => {
        const w = new Worker(new URL(import.meta.url), { workerData: true });
        const feed = () => (next < files.length ? w.postMessage(files[next++]) : w.terminate().then(resolve));
        w.on('message', r => { for (const t of r) all.push(t); feed(); });
        w.on('error', reject);
        feed();
    })));
    console.log('Монет: ' + files.length + '\n\n| Формація | Стиль | Період | Угод | Тейків, % | Сер. чистий R | ± | PF |\n|---|---|---|---|---|---|---|---|');
    for (const type of TYPES) for (const style of Object.keys(F.STYLES)) for (const [name, ok] of [['раніше', t => t.time < fresh], ['свіжий', t => t.time >= fresh]]) {
        const s = summary(all.filter(t => t.type === type && t.style === style && ok(t)));
        const f = (v, d) => (v === null ? '—' : v.toFixed(d));
        console.log(`| ${F.NAMES[type]} | ${F.STYLES[style].tf}m | ${name} | ${s.n} | ${f(s.win, 1)} | ${f(s.avg, 3)} | ${f(s.err, 3)} | ${f(s.pf, 2)} |`);
    }
} else if (!isMainThread && workerData) {
    parentPort.on('message', file => parentPort.postMessage(runCandles(path.basename(file, '.json'), load(file))));
}
