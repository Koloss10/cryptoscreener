// Перевірка стратегії «Злам структури» (js/trade/bos-core.js) на історії хвилинних свічок Binance USDT-M.
// Дані — файли <dir>/<SYM>.bin із публічного архіву data.binance.vision (записи по 24 байти: int32 хвилина від
// 2026-01-01 UTC, float32 open, high, low, close, обсяг у $). Завантажувач: tools/bos-download.py.
// Запуск: node tools/bos-backtest.mjs <dir> [out.json]
// Варіанти — VARIANTS нижче; BOS_CONFIG=файл.json — перевірити лише свою стратегію з конструктора вкладки «Бот»
// (вміст settings.bos або масив таких; монети чорного списку, «одна монета», TradFi, портфель і сума угоди — з першого); BOS_NATR_TF — таймфрейм NATR у хв (5 за замовчуванням). Періоди: до періоду автора (поза вибіркою),
// період автора 13.09–11.12 (на ньому він підбирав налаштування), після (12–16.12, поза вибіркою).
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { Worker, isMainThread, parentPort, workerData } from 'node:worker_threads';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const B = require('../js/trade/bos-core.js');
const BC = require('../js/trade/bos-config.js');

const MIN = d => (Date.parse(d + 'T00:00:00Z') - Date.parse('2026-01-01T00:00:00Z')) / 60000;
export const PERIODS = [
    { key: 'before', name: '15.06–12.09 (поза вибіркою)', from: MIN('2026-06-15'), to: MIN('2026-09-13') },
    { key: 'author', name: '13.09–11.12 (період автора)', from: MIN('2026-09-13'), to: MIN('2026-12-12') },
    { key: 'after', name: '12.12–16.12 (поза вибіркою)', from: MIN('2026-12-12'), to: MIN('2026-12-18') },
];
// Бот автора з відео (+1616 %): лише Short, вхід на підході 0,3 NATR; монети з NATR 2–4 і обсягом від 75 млн $
// (так він казав у відео; розподіл його угод на знімках «Что влияет» — NATR 2,0–2,5, обсяг 120–450 млн $).
const NATR_TF = +(process.env.BOS_NATR_TF || 5);
export const AUTHOR = { side: 'short', entry: 'approach', entryNatr: 0.3, minNatr: 2, maxNatr: 4, minVol24: 75e6, natrTf: NATR_TF };
// BOS_CONFIG — один конфіг або масив конфігів (кожен — окремий варіант; портфель, сума й монети — з першого)
const OWN_LIST = process.env.BOS_CONFIG ? [].concat(JSON.parse(fs.readFileSync(process.env.BOS_CONFIG, 'utf8'))).map(x => BC.toEngine(x)) : null;
const OWN = OWN_LIST ? OWN_LIST[0] : null;
// t = 0 у файлах — 2026-01-01 00:00 UTC (для розкладу входів)
const T0 = Date.parse('2026-01-01T00:00:00Z') / 60000;
const ALL_VARIANTS = [
    { key: 'author', name: 'як у автора (Short)', opt: AUTHOR },
    { key: 'author-long', name: 'те саме, лише Long', opt: { ...AUTHOR, side: 'long' } },
    { key: 'author-both', name: 'те саме, обидва боки', opt: { ...AUTHOR, side: 'both' } },
    { key: 'author-break', name: 'Short, вхід на пробої 0,2 NATR', opt: { ...AUTHOR, entry: 'break', entryNatr: 0.2 } },
    { key: 'author-grid8', name: 'Short, 8 тейків далі цілі', opt: { ...AUTHOR, grid: 8, gridSpan: 8 / 6 } },
    { key: 'author-optim', name: 'Short, оптимістичний порядок у свічці', opt: { ...AUTHOR, optimistic: true } },
    { key: 'author-z03', name: 'як у автора, закол 0,3 NATR (пізніший знімок)', opt: { ...AUTHOR, zakol: 0.3 } },
    { key: 'screens', name: 'фільтри зі знімків (NATR ≥ 0,8, 5 млн $), закол 0,3', opt: { ...AUTHOR, minNatr: 0.8, maxNatr: Infinity, minVol24: 5e6, zakol: 0.3 } },
    { key: 'constructor', name: 'Short, фільтри конструктора (NATR ≥ 0,8, 5 млн $)', opt: { ...AUTHOR, minNatr: 0.8, maxNatr: Infinity, minVol24: 5e6 } },
];
export const VARIANTS = (OWN_LIST ? OWN_LIST.map((o, k) => ({ key: k ? 'config' + k : 'config', name: 'своя стратегія з конструктора' + (k ? ' №' + (k + 1) : ''),
    opt: { ...o.opt, natrTf: NATR_TF } })) : ALL_VARIANTS).map(v => ({ ...v, opt: { ...v.opt, t0: T0 } }));
const PF = OWN ? OWN.pf : { maxOpen: 2, lossN: 3, lossWin: 1440, lossPause: 60 };
const STAKE = OWN ? OWN.stake : 200;

// Акції, фонди, індекси, валюти й сировина (TradFi) — автор їх виключав; список складено вручну за назвами контрактів Binance
export const TRADFI = new Set(`AAOI AAPL ABBV ACN ADBE AKAM ALAB AMAT AMC AMDL AMD AMGN AMZN ANET ANTHROPIC APLD ARM ASML ASTS AVGO
AXTI BABA BAC BITO BMNR BRKB BYD CCJ CEG CIEN COHR COIN COST CRCL CRDO CRM CRML CRWD CRWV CSCO
CSOPSAMSUNG2L CSOPSKHYNIX2L CVNA CXMT DDOG DELL DIS DJT DKNG EBAY EWJ EWY EWZS EWZ FLNC GDX GEV GLW GME GOOGL
GTLB HANA HANMI HIMS HK0625 HK0700 HK0992 HK1810 HK1888 HOOD HPE HUT HYUNDAI IBIT IBKR IBM IGV INTC IONQ IREN
IWM JNJ JPM KLAC KODEX200 KUAISHOU LGELECTRONICS LITE LLY LRCX MARA MCD MDB MELI MEITUAN META MRK MRNA MRVL MSFT
MSTR MSTU MU MUU NATGAS NAVER NBIS NFLX NIO NKE NOK NOW NVDA NVDL NVO OKLO OPENAI ORCL OXY PANW
PDD PFE PLTR POPMART PYPL QCOM QQQ RDDT RDW RIVN RKLB SAMSUNGEM SAMSUNG SHOP SKHYNIX SKHY SLX SMCI SMH SMR
SNDK SNOW SNPS SOFI SONY SOXL SOXS SOXX SPY SQQQ TEM TENCENT TMF TQQQ TSLA TSLL TSM TTWO TXN TZA
UBER UNH UNITREE URNM UVXY VKTX WDC WMT XBI XIAOMI XLE XOM ZHIPU MINIMAX ZHONGJI CL COPPER BZ XAU XAG
XAUT XPT XPD PAXG USDBRL USDC BTCDOM DEFI`.split(/\s+/).map(x => x + 'USDT'));

export function load(file) {
    const buf = fs.readFileSync(file);
    const n = Math.floor(buf.length / 24);
    const dv = new DataView(buf.buffer, buf.byteOffset, buf.length);
    const c = { t: new Float64Array(n), o: new Float64Array(n), h: new Float64Array(n), l: new Float64Array(n), c: new Float64Array(n), v: new Float64Array(n) };
    for (let i = 0; i < n; i++) {
        const b = i * 24;
        c.t[i] = dv.getInt32(b, true);
        c.o[i] = dv.getFloat32(b + 4, true); c.h[i] = dv.getFloat32(b + 8, true);
        c.l[i] = dv.getFloat32(b + 12, true); c.c[i] = dv.getFloat32(b + 16, true); c.v[i] = dv.getFloat32(b + 20, true);
    }
    return c;
}

function runFile(file) {
    const sym = path.basename(file, '.bin');
    const c = load(file);
    const out = {};
    for (const v of VARIANTS) {
        out[v.key] = B.runSymbol(c, v.opt, PERIODS[0].from, PERIODS[PERIODS.length - 1].to)
            .map(t => ({ sym, t: t.t, tx: t.tx, dir: t.dir, ret: +t.ret.toFixed(4), fills: t.fills, reason: t.reason, risk: +t.riskPct.toFixed(3), natr: +t.natr.toFixed(3) }));
    }
    return out;
}

function summary(all) {
    const rows = [];
    for (const v of VARIANTS) for (const p of PERIODS) {
        const raw = all[v.key].filter(t => t.t >= p.from && t.t < p.to);
        const pf = B.portfolio(raw, PF);
        rows.push({ variant: v.key, period: p.key, raw: B.stats(raw, STAKE), portfolio: B.stats(pf, STAKE) });
    }
    return rows;
}

if (isMainThread && process.argv[1] && import.meta.url.endsWith(path.basename(process.argv[1]))) {
    const dir = process.argv[2], outFile = process.argv[3] || 'bos-result.json';
    const skip = s => (OWN ? (OWN.tradfi ? false : TRADFI.has(s)) || OWN.bl.includes(s) || (OWN.coin !== null && s !== OWN.coin) : TRADFI.has(s));
    const files = fs.readdirSync(dir).filter(f => f.endsWith('.bin') && !skip(f.slice(0, -4))).map(f => path.join(dir, f));
    const all = Object.fromEntries(VARIANTS.map(v => [v.key, []]));
    const nW = Math.max(1, os.cpus().length);
    let next = 0, done = 0;
    await Promise.all(Array.from({ length: nW }, () => new Promise((resolve, reject) => {
        const w = new Worker(new URL(import.meta.url), { workerData: true });
        const feed = () => (next < files.length ? w.postMessage(files[next++]) : w.terminate().then(resolve));
        w.on('message', r => { for (const k in r) all[k].push(...r[k]); if (++done % 50 === 0) process.stderr.write(`${done}/${files.length}\n`); feed(); });
        w.on('error', reject);
        feed();
    })));
    const rows = summary(all);
    fs.writeFileSync(outFile, JSON.stringify({ symbols: files.length, rows, trades: all }));
    for (const r of rows) {
        const f = s => `${String(s.n).padStart(5)} угод  win ${s.winPct.toFixed(1).padStart(5)} %  PF ${s.pf.toFixed(2)}  сер ${s.avgPct.toFixed(3).padStart(7)} %  200$/1000$: ${s.retPct.toFixed(1).padStart(7)} %  DD ${s.ddPct.toFixed(1)} %  150%бал: ${s.cmpPct.toFixed(0)} %`;
        console.log(`${r.variant.padEnd(13)} ${r.period.padEnd(7)} усі: ${f(r.raw)} | портфель: ${f(r.portfolio)}`);
    }
} else if (!isMainThread && workerData) {
    parentPort.on('message', file => parentPort.postMessage(runFile(file)));
}
