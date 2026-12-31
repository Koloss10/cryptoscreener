// Smoke-тест у headless Chromium з підміною мережі: node tests/smoke.js
const assert = require('node:assert/strict');
const path = require('node:path');
const fs = require('node:fs');
const http = require('node:http');
const { chromium } = require('playwright');

const PAGE = 'file://' + path.resolve(__dirname, '..', 'index.html');
const BASE = { BTCUSDT: 80000, ETHUSDT: 3000, NEARUSDT: 4 };

function klines(sym, n) {
    const base = BASE[sym] || 100;
    return Array.from({ length: n }, (_, i) => {
        const o = base * (1 + Math.sin(i / 9) * 0.01), c = base * (1 + Math.sin((i + 1) / 9) * 0.01);
        return [Date.now() - (n - i) * 3600000, o, Math.max(o, c) * 1.003, Math.min(o, c) * 0.997, c, 1000 + i];
    });
}

async function mockBinance(page, { slowBtc = false } = {}) {
    await page.route('**/api/v3/**', async route => {
        const u = new URL(route.request().url());
        const sym = u.searchParams.get('symbol') || '';
        if (slowBtc && sym === 'BTCUSDT' && u.pathname.endsWith('/klines')) await new Promise(r => setTimeout(r, 900));
        let body;
        if (u.pathname.endsWith('/klines')) body = klines(sym, +u.searchParams.get('limit'));
        else if (u.pathname.endsWith('/depth')) body = { bids: [['79990', '1.2']], asks: [['80010', '1.1']] };
        else body = sym ? { priceChangePercent: '1.5', quoteVolume: '9e8' }
            : [{ symbol: 'BTCUSDT', lastPrice: '4', priceChangePercent: '3.1', quoteVolume: '5e8' }];
        await route.fulfill({ status: 200, contentType: 'application/json', headers: { 'access-control-allow-origin': '*' }, body: JSON.stringify(body) });
    });
}

// Телефон (як у Digash): простори, сортування й «Фільтри і вигляд» — в аркуші знизу; розділи — нижнє меню й аркуш «Ще»
async function openSpaces(page) { if (!(await page.isVisible('#chPanel'))) await page.click('#chSpaceBtn'); }
async function closeSpaces(page) { if (await page.isVisible('#chPanelClose')) await page.click('#chPanelClose'); }
async function goTab(page, id) {
    if (await page.isVisible(`#mNav [data-tab="${id}"]`)) { await page.click(`#mNav [data-tab="${id}"]`); return; }
    await page.click('#mNav [data-more]');
    await page.click(`#moreSheet [data-tab="${id}"]`);
}

const shotOf = async (page, sel, name) => { if (process.env.SHOTS) await page.locator(sel).screenshot({ path: `${process.env.SHOTS}/${name}.png` }); };
const SHARD = process.env.SHARD ? process.env.SHARD.split('/').map(Number) : null;
let seen = 0;
async function run(name, fn, browser) {
    if (process.env.ONLY && !name.includes(process.env.ONLY)) return;   // ONLY=trade node tests/smoke.js — лише потрібні тести
    if (SHARD && seen++ % SHARD[1] !== SHARD[0] - 1) return;            // SHARD=1/4 — кожен четвертий тест (частини можна запускати паралельно)
    const page = await browser.newPage({ viewport: { width: 390, height: 800 } });
    const errors = [];
    page.on('pageerror', e => errors.push(e.message));
    page.on('console', m => { if (/Content Security Policy|violates the following/i.test(m.text())) errors.push('CSP: ' + m.text().slice(0, 200)); });
    await page.route('**/www.deribit.com/**', r => r.abort());
    await page.route('**/api.bybit.com/**', r => r.abort());           // запасне джерело Bybit: без мережі, якщо тест не підмінить сам
    try { await fn(page); assert.deepEqual(errors, [], 'page errors'); console.log('ok   ' + name); }
    catch (e) { console.error('FAIL ' + name + ': ' + e.message); process.exitCode = 1; }
    finally { await page.close(); }
}

(async () => {
    const browser = await chromium.launch();
    // Сторінка через http, а не file://: інакше маніфест недоступний, а Chromium інколи губить localStorage після перезавантаження
    const server = http.createServer((req, res) => {
        const f = path.join(__dirname, '..', req.url === '/' ? 'index.html' : req.url.split('?')[0]);
        fs.readFile(f, (err, data) => { if (err) { res.writeHead(404); res.end(); } else { res.writeHead(200, /\.mjs$/.test(f) ? { 'content-type': 'text/javascript' } : {}); res.end(data); } });
    }).listen(0);
    const port = server.address().port;

    // --- меню профілю: імʼя й вигляд на цьому пристрої, власний акаунт Scope (окремий від Pilot) ---
    await run('profile menu: opens from the avatar, saves name, colour and start tab on this device, shows a guest account', async page => {
        await mockBinance(page);
        await page.route('**/ozffbhmfyoerdiosbfqq.supabase.co/**', r => r.abort());
        await page.goto(PAGE); await page.waitForTimeout(600);
        assert.equal(await page.textContent('#pfAvatar'), '?');
        assert.equal(await page.isVisible('#pfMenu'), false);
        await page.click('#pfBtn');
        assert.equal(await page.isVisible('#pfMenu'), true);
        assert.equal(await page.getAttribute('#pfBtn', 'aria-expanded'), 'true');
        await page.fill('#pfName', 'Андрій Коваль');
        assert.equal(await page.textContent('#pfAvatar'), 'АК');
        assert.equal(await page.textContent('#pfMenuName'), 'Андрій Коваль');
        await page.click('#pfColors [data-color="cyan"]');
        assert.equal(await page.getAttribute('#pfAvatar', 'data-color'), 'cyan');
        await page.selectOption('#pfStart', 'dens');
        await page.waitForFunction(() => /Гість/.test(document.getElementById('pfAcct').textContent));
        assert.match(await page.textContent('#pfLoginLbl'), /Увійти або зареєструватися/);
        assert.equal(await page.isVisible('#pfSignOut'), false);
        assert.equal(await page.locator('#pfMenu a[href*="Orbix"]').count(), 0);                 // окремий акаунт: без переходів у Pilot
        // на телефоні меню не виходить за екран
        const box = await page.$eval('#pfMenu', e => { const r = e.getBoundingClientRect(); return { l: r.left, r: r.right }; });
        assert.ok(box.l >= 0 && box.r <= 390, JSON.stringify(box));
        assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1));
        await page.keyboard.press('Escape');
        assert.equal(await page.isVisible('#pfMenu'), false);
        // після перезавантаження: те саме імʼя, колір і стартова вкладка «Плотності»
        await page.reload(); await page.waitForTimeout(600);
        assert.equal(await page.textContent('#pfAvatar'), 'АК');
        assert.equal(await page.getAttribute('#pfAvatar', 'data-color'), 'cyan');
        assert.equal(await page.$eval('#view-dens', e => e.classList.contains('hidden')), false);
        // клік поза меню закриває його
        await page.click('#pfBtn');
        await page.mouse.click(5, 700);
        assert.equal(await page.isVisible('#pfMenu'), false);
    }, browser);

    await run('profile menu: a tab link in the address wins over the start tab; reset clears only Scope keys', async page => {
        await mockBinance(page);
        await page.route('**/ozffbhmfyoerdiosbfqq.supabase.co/**', r => r.abort());
        // Профіль кладемо один раз зі сторінки, а не скриптом перед кожним завантаженням: такий скрипт виконується й після
        // скидання, і якщо sessionStorage ще не встиг побачити позначку «вже засіяно», він повертав старий профіль (тест падав)
        await page.goto(PAGE); await page.waitForTimeout(300);
        await page.evaluate(() => { localStorage.setItem('okavo_scope_profile_v1', JSON.stringify({ name: 'Ann', startTab: 'dens' })); localStorage.setItem('zorya3', 'pilot-bots'); });
        await page.goto(PAGE + '?again#cmp'); await page.waitForTimeout(600);
        assert.equal(await page.$eval('#view-cmp', e => e.classList.contains('hidden')), false);
        assert.equal(await page.$eval('#view-dens', e => e.classList.contains('hidden')), true);
        page.once('dialog', d => d.accept());
        await page.click('#pfBtn');
        await Promise.all([page.waitForEvent('load'), page.click('#pfReset')]);
        await page.waitForTimeout(400);
        // Видалення з localStorage між процесами браузера доходить із затримкою: чекаємо до 3 с, а якщо ні — пояснюємо, що бачимо
        const cleared = await page.waitForFunction(() => localStorage.getItem('okavo_scope_profile_v1') === null, null, { timeout: 3000 }).then(() => true, () => false);
        const diag = await page.evaluate(() => JSON.stringify({ seeded: sessionStorage.getItem('seeded'), nav: (performance.getEntriesByType('navigation')[0] || {}).type, prof: localStorage.getItem('okavo_scope_profile_v1') }));
        assert.ok(cleared, 'профіль не стерто: ' + diag);
        assert.equal(await page.evaluate(() => localStorage.getItem('zorya3')), 'pilot-bots');     // дані Pilot не чіпаємо
        assert.equal(await page.textContent('#pfAvatar'), '?');
    }, browser);

    // --- вкладка «Скринер» (live): підроблені WebSocket і fapi REST ---
    async function liveSetup(page, { kl } = {}) {
        await page.addInitScript(() => {
            window.__sockets = [];
            window.WebSocket = class {
                constructor(url) { this.url = url; window.__sockets.push(this); setTimeout(() => this.onopen && this.onopen(), 0); }
                close() {}
            };
        });
        const now = Math.floor(Date.now() / 60000) * 60000;
        const fk = (spikeLast) => Array.from({ length: 130 }, (_, i) => {
            const t = now - (129 - i) * 60000, close = 100 + Math.sin(i / 5);
            return [t, close, close + 0.4, close - 0.4, close, 10, t + 59999, i >= 125 ? spikeLast : 1000];
        });
        await page.route('**/fapi/v1/**', route => {
            const u = new URL(route.request().url());
            const tk = (symbol, q) => ({ symbol, lastPrice: '100', priceChangePercent: '1.5', quoteVolume: String(q) });
            const info = (symbol, type) => ({ symbol, status: 'TRADING', contractType: type === 'COIN' ? 'PERPETUAL' : 'TRADIFI_PERPETUAL', underlyingType: type });
            const body = u.pathname.endsWith('/exchangeInfo')
                ? { symbols: [info('BTCUSDT', 'COIN'), info('ETHUSDT', 'COIN'), info('1000PEPEUSDT', 'COIN'), info('NVDAUSDT', 'EQUITY')] }
                : u.pathname.endsWith('/ticker/24hr')
                ? [tk('BTCUSDT', 9e9), tk('ETHUSDT', 5e9), tk('NVDAUSDT', 4e9), tk('1000PEPEUSDT', 1e9), tk('SOLUSDT_250101', 9e10)]
                : ((kl && kl(u.searchParams.get('symbol'))) || fk(u.searchParams.get('symbol') === 'ETHUSDT' ? 9000 : 1000));
            return route.fulfill({ status: 200, contentType: 'application/json', headers: { 'access-control-allow-origin': '*' }, body: JSON.stringify(body) });
        });
        await page.route('**/api/v3/**', r => r.abort());
        await page.route(/\/\/(www\.okx\.com|api\.bitget\.com|api\.gateio\.ws|contract\.mexc\.com)\//, r => r.abort());      // пряме читання бірж: за замовчуванням недоступне
        await page.goto(PAGE); await page.waitForTimeout(500);
        // сокет відкрито й пішли перші дані (порожній масив markPrice) → «Наживо»
        await page.evaluate(() => {
            const ws = window.__sockets[0];
            ws.onopen();
            ws.onmessage({ data: JSON.stringify({ stream: '!markPrice@arr@1s', data: [] }) });
            window.liveFeed.tick();
        });
        await page.evaluate(() => window.openTab('charts', document.getElementById('nav-charts')));   // за замовчуванням відкриті «Графіки»
    }

    // --- вкладка «Графіки»: сітка міні-графіків з того самого потоку ---
    await run('charts: grid of mini charts sorted by workspace rule, favourites, workspaces, opens the big chart', async page => {
        await liveSetup(page);
        await page.evaluate(() => window.openTab('charts', document.getElementById('nav-charts')));
        await page.waitForTimeout(300);
        const syms = () => page.$$eval('#chGrid .ch-card', cs => cs.map(c => c.dataset.sym));
        assert.equal((await syms()).length, 3);                                     // лише крипто (як у «Скринері»): без акції NVDA
        assert.equal(await page.locator('#chSpaces .ch-space:not(.ch-add)').count(), 3);
        assert.match(await page.textContent('#chCount'), /3 з 3 монет/);
        // сплеск обсягу: ETH має ×9 за останні 5 хв
        await openSpaces(page);
        await page.selectOption('#chSort', 'spike');
        assert.equal((await syms())[0], 'ETHUSDT');
        await page.selectOption('#chSort', 'vol24');
        assert.deepEqual(await syms(), ['BTCUSDT', 'ETHUSDT', '1000PEPEUSDT']);
        await closeSpaces(page);
        // шапка картки в один рядок: тикер з .F, метрики за 24 год на графіку, внизу — простір і таймфрейм
        assert.match(await page.textContent('#chGrid .ch-card[data-sym="ETHUSDT"] .ch-sym'), /^ETH\.F$/);
        assert.match(await page.textContent('#chGrid .ch-card[data-sym="ETHUSDT"] [data-m="vol24"]'), /\$/);
        assert.equal(await page.textContent('#chSpaceName'), 'Ріст');
        assert.equal(await page.isVisible('#chDock'), true);
        assert.equal(await page.isVisible('#mNav'), true);
        assert.equal(await page.isVisible('.sc-nav'), false);
        // на полотні намальовано свічки (непрозорі пікселі)
        const painted = await page.$eval('#chGrid .ch-card canvas', cv => {
            const d = cv.getContext('2d').getImageData(0, 0, cv.width, cv.height).data;
            let n = 0; for (let i = 3; i < d.length; i += 4) if (d[i]) n++; return n;
        });
        assert.ok(painted > 200, 'canvas painted: ' + painted);
        // таймфрейм картки
        await page.click('#chGrid .ch-card[data-sym="BTCUSDT"] [data-ctf="15m"]');
        assert.equal(await page.$eval('#chGrid .ch-card[data-sym="BTCUSDT"] [data-ctf="15m"]', b => b.classList.contains('ch-on')), true);
        // обране й фільтр «Лише обране» (у згорнутому блоці «Фільтри і вигляд»)
        await page.click('#chGrid .ch-card[data-sym="1000PEPEUSDT"] [data-fav]');
        await page.click('#chFavOnly');
        assert.equal(await page.getAttribute('#chFavOnly', 'aria-pressed'), 'true');
        assert.deepEqual(await syms(), ['1000PEPEUSDT']);
        await page.click('#chFavOnly');
        assert.equal((await syms()).length, 3);
        // 🔔 без входу: підказка, сітка не порожня
        await page.click('#chAlertsOnly');
        await page.waitForTimeout(200);
        assert.match(await page.textContent('#chFilterNote'), /входу/);
        assert.equal((await syms()).length, 3);
        await page.click('#chAlertsOnly');
        assert.equal(await page.isVisible('#chFilterNote'), false);
        // новий простір — копія поточного, зберігається між перезавантаженнями
        await openSpaces(page);
        await page.click('#chSpaces [data-space-add]');                          // відкривається майстер простору
        assert.equal(await page.isVisible('#chWiz'), true);
        await page.click('#wzSave');
        assert.equal(await page.locator('#chSpaces .ch-space:not(.ch-add)').count(), 4);
        assert.equal(await page.inputValue('#chSort'), 'vol24');
        await openSpaces(page);
        await page.click('#chMore summary');
        await page.fill('#chName', 'Мій набір'); await page.dispatchEvent('#chName', 'change');
        assert.match(await page.textContent('#chSpaces .ch-on'), /Мій набір/);
        const saved = await page.evaluate(() => JSON.parse(localStorage.getItem('okavo_scope_charts_v1')));
        assert.equal(saved.spaces.length, 4); assert.deepEqual(saved.favs, ['1000PEPEUSDT']);
        // компактний режим ховає метрики
        await page.check('#chCompact');
        assert.equal(await page.isVisible('#chGrid .ch-card .ch-stats'), false);
        // на телефоні сторінка не прокручується вбік
        assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1));
        // назва монети відкриває великий графік у «Монетах»
        await closeSpaces(page);
        await page.click('#chGrid .ch-card[data-sym="ETHUSDT"] [data-open]');
        assert.equal(await page.$eval('#view-coins', e => e.classList.contains('hidden')), false);
    }, browser);

    await run('charts assistant: signal and risk plan for a coin, fills the trade form without sending anything', async page => {
        const sent = [];
        page.on('request', r => { if (/supabase\.co\/functions/.test(r.url())) sent.push(r.url()); });
        await page.route('**/ozffbhmfyoerdiosbfqq.supabase.co/**', r => r.abort());
        const now = Math.floor(Date.now() / 60000) * 60000;
        // ETH: рівний ріст 100 → ~113 за 130 хв (≈ +1.3% за 15 хв), сплеск обсягу в останні 5 хв → сигнал LONG
        const rising = () => Array.from({ length: 130 }, (_, i) => {
            const t = now - (129 - i) * 60000, close = 100 + i * 0.1;
            return [t, close - 0.1, close + 0.2, close - 0.2, close, 10, t + 59999, i >= 125 ? 9000 : 1000];
        });
        await liveSetup(page, { kl: sym => sym === 'ETHUSDT' ? rising() : null });
        await page.evaluate(() => window.openTab('charts', document.getElementById('nav-charts')));
        await page.waitForTimeout(300);
        assert.equal(await page.isVisible('#asPanel'), false);
        await page.click('#chGrid .ch-card[data-sym="ETHUSDT"] [data-assist]');
        assert.equal(await page.isVisible('#asPanel'), true);
        assert.match(await page.textContent('#asSignal'), /Сигнал: LONG/);
        assert.match(await page.textContent('#asPlan'), /Стоп/);
        assert.equal(await page.isDisabled('#asGo'), false);
        await page.fill('#as_riskPct', '0.5'); await page.dispatchEvent('#as_riskPct', 'change');
        const notional = await page.getAttribute('#asGo', 'data-notional');
        assert.ok(+notional >= 5 && +notional <= 5000, notional);
        assert.equal(JSON.parse(await page.evaluate(() => localStorage.getItem('okavo_scope_assist_v1'))).riskPct, 0.5);
        // монета без сигналу: кнопка вимкнена
        await page.click('#chGrid .ch-card[data-sym="BTCUSDT"] [data-assist]');
        assert.match(await page.textContent('#asSignal'), /Сигналу немає/);
        assert.equal(await page.isDisabled('#asGo'), true);
        await page.click('#chGrid .ch-card[data-sym="ETHUSDT"] [data-assist]');
        await page.click('#asGo');
        assert.equal(await page.$eval('#view-trade', e => e.classList.contains('hidden')), false);
        const ts = await page.evaluate(() => ({ symbol: window.tradeState.symbol, notional: window.tradeState.notional, lev: window.tradeState.lev, hint: window.tradeState.hint }));
        assert.equal(ts.symbol, 'ETHUSDT'); assert.equal(ts.notional, notional); assert.equal(ts.lev, '3'); assert.match(ts.hint, /LONG/);
        assert.deepEqual(sent, []);                                                   // на сервер торгівлі нічого не пішло
    }, browser);

    await run('charts on a phone: 9 cards by default, own limit for the phone, off-screen cards are not redrawn', async page => {
        await page.addInitScript(() => {
            window.__sockets = [];
            window.WebSocket = class { constructor(url) { this.url = url; window.__sockets.push(this); setTimeout(() => this.onopen && this.onopen(), 0); } close() {} };
        });
        const now = Math.floor(Date.now() / 60000) * 60000;
        const syms = Array.from({ length: 12 }, (_, i) => i === 0 ? 'BTCUSDT' : `C${i}USDT`);
        await page.route('**/fapi/v1/**', route => {
            const u = new URL(route.request().url());
            const body = u.pathname.endsWith('/ticker/24hr')
                ? syms.map((symbol, i) => ({ symbol, lastPrice: '100', priceChangePercent: '1', quoteVolume: String(1e10 / (i + 1)) }))
                : u.pathname.endsWith('/klines') ? Array.from({ length: 130 }, (_, i) => { const t = now - (129 - i) * 60000, c = 100 + Math.sin(i / 5); return [t, c, c + 0.4, c - 0.4, c, 10, t + 59999, 1000]; })
                : [];
            return route.fulfill({ status: 200, contentType: 'application/json', headers: { 'access-control-allow-origin': '*' }, body: JSON.stringify(body) });
        });
        await page.route('**/api/v3/**', r => r.abort());
        await page.route(/\/\/(www\.okx\.com|api\.bitget\.com|api\.gateio\.ws|contract\.mexc\.com)\//, r => r.abort());
        await page.goto(PAGE); await page.waitForTimeout(500);
        await page.evaluate(() => { const ws = window.__sockets[0]; ws.onopen(); ws.onmessage({ data: JSON.stringify({ stream: '!markPrice@arr@1s', data: [] }) }); window.liveFeed.tick(); });
        await page.waitForTimeout(300);
        const cards = () => page.locator('#chGrid .ch-card').count();
        assert.equal(await cards(), 9);                                         // телефон: 9 карток за замовчуванням (з 17.12.2026)
        assert.match(await page.textContent('#chCount'), /9 з 12 монет · телефон/);
        assert.equal(await page.inputValue('#chLimit'), '9');
        await openSpaces(page);
        await page.click('#chMore summary');
        await page.selectOption('#chLimit', '4');
        assert.equal(await cards(), 4);
        assert.equal(await page.evaluate(() => localStorage.getItem('okavo_scope_charts_phone_limit')), '4');
        await page.selectOption('#chLimit', '9');
        assert.equal(await cards(), 9);
        assert.equal(await page.evaluate(() => localStorage.getItem('okavo_scope_charts_v1')), null);   // простір не чіпаємо
        // картка далеко внизу не перемальовується, поки її не прокрутять в екран
        await page.waitForTimeout(300);
        const last = page.locator('#chGrid .ch-card').last();
        assert.equal(await last.getAttribute('data-stale'), '1');                // поза екраном — не малювали
        await last.scrollIntoViewIfNeeded(); await page.waitForTimeout(300);
        assert.equal(await last.getAttribute('data-stale'), null);               // прокрутили — намальовано
        await page.evaluate(() => window.redrawCharts());
        assert.equal(await last.getAttribute('data-stale'), null);
        assert.equal(await page.locator('#chGrid .ch-card').first().getAttribute('data-stale'), '1');   // перша тепер поза екраном
        const painted = await last.locator('canvas').evaluate(cv => { const d = cv.getContext('2d').getImageData(0, 0, cv.width, cv.height).data; let n = 0; for (let i = 3; i < d.length; i += 4) if (d[i]) n++; return n; });
        assert.ok(painted > 200, 'canvas painted: ' + painted);
        // широкий екран: знову ліміт простору
        await page.setViewportSize({ width: 1280, height: 800 }); await page.waitForTimeout(300);
        assert.equal(await cards(), 9);
        assert.doesNotMatch(await page.textContent('#chCount'), /телефон/);
    }, browser);

    await run('charts: before the feed delivers rows the grid waits instead of erroring', async page => {
        await page.addInitScript(() => { window.WebSocket = class { constructor() {} close() {} }; });
        await page.route('**/fapi/v1/**', r => r.abort());
        await page.route('**/api/v3/**', r => r.abort());
        await page.goto(PAGE + '#charts'); await page.waitForTimeout(500);
        assert.equal(await page.$eval('#view-charts', e => e.classList.contains('hidden')), false);
        assert.match(await page.textContent('#chGrid'), /Чекаю дані з біржі/);
    }, browser);

    await run('charts: 1h on a card loads hourly candles from the exchange and draws them', async page => {
        const asked = [];
        page.on('request', r => { const u = r.url(); if (/klines/.test(u) && /interval=1h/.test(u)) asked.push(u); });
        await liveSetup(page);
        await page.evaluate(() => window.openTab('charts', document.getElementById('nav-charts')));
        await page.waitForTimeout(300);
        await page.click('#chGrid .ch-card[data-sym="BTCUSDT"] [data-ctf="1h"]');
        await page.waitForTimeout(500);
        assert.ok(asked.some(u => u.includes('symbol=BTCUSDT')), JSON.stringify(asked));
        const painted = await page.$eval('#chGrid .ch-card[data-sym="BTCUSDT"] canvas', cv => {
            const d = cv.getContext('2d').getImageData(0, 0, cv.width, cv.height).data;
            let n = 0; for (let i = 3; i < d.length; i += 4) if (d[i]) n++; return n;
        });
        assert.ok(painted > 200, 'canvas painted: ' + painted);
        // простір цілком на 4h
        // на телефоні таймфрейм простору — у панелі знизу; 4h і 1d — за кнопкою «⋯»
        await page.click('#chDockTf [data-dock-more]');
        await page.click('#chDockTf [data-tf="4h"]');
        assert.equal(await page.$eval('#chDockTf [data-tf="4h"]', b => b.getAttribute('aria-pressed')), 'true');
        assert.equal(await page.$eval('#chTf [data-tf="4h"]', b => b.getAttribute('aria-pressed')), 'true');
    }, browser);

    await run('charts: a card zooms with the wheel, scrolls history by dragging and goes back on double click', async page => {
        await liveSetup(page);
        await page.evaluate(() => window.openTab('charts', document.getElementById('nav-charts')));
        await page.waitForTimeout(500);
        const sel = '#chGrid .ch-card[data-sym="BTCUSDT"]';
        const view = async () => (await page.$eval(sel, c => c.dataset.view)).split(',').map(Number);   // [видно свічок, зсув, усього]
        const [bars0, end0, total] = await view();
        assert.equal(end0, 0);
        assert.ok(total >= bars0 && bars0 >= 15, `view ${bars0},${end0},${total}`);
        await page.locator(sel + ' canvas').scrollIntoViewIfNeeded();        // на вузькому екрані картка може бути нижче видимої частини
        const box = await page.locator(sel + ' canvas').boundingBox();
        // колесо вгору — наближення: видно менше свічок
        await page.mouse.move(box.x + box.width * 0.6, box.y + box.height / 2);
        await page.mouse.wheel(0, -300);
        await page.waitForTimeout(100);
        const [bars1] = await view();
        assert.ok(bars1 < bars0, `zoom in: ${bars0} → ${bars1}`);
        // перетягування вправо — давніші свічки
        await page.mouse.down();
        await page.mouse.move(box.x + box.width * 0.6 + 120, box.y + box.height / 2, { steps: 6 });
        await page.mouse.up();
        const [, end1] = await view();
        assert.ok(end1 > 0, 'drag scrolls into history: ' + end1);
        // подвійний клік — назад до останніх свічок у типовому масштабі простору
        await page.dblclick(sel + ' canvas');
        const [bars2, end2] = await view();
        assert.equal(end2, 0);
        assert.equal(bars2, Math.min(60, total));
        // кількість свічок на картці — налаштування простору
        await openSpaces(page);
        await page.click('#chMore summary');
        await page.selectOption('#chBars', '100');
        assert.equal((await page.evaluate(() => JSON.parse(localStorage.getItem('okavo_scope_charts_v1')))).spaces[0].bars, 100);
    }, browser);

    await run('charts: workspace wizard sets grid size, range filters, several sorts and a frozen order; formations highlight cards', async page => {
        // свіжа формація ETH (історія вкладки «Формації» в браузері)
        await page.addInitScript(() => {
            if (sessionStorage.getItem('seeded')) return;
            sessionStorage.setItem('seeded', '1');
            const now = Date.now();
            localStorage.setItem('cs_form_v1', JSON.stringify({ signals: [{ id: 'x1', symbol: 'ETHUSDT', type: 'surge', side: 'long', time: now - 60000, entry: 100, stop: 99, take: 102, status: 'open' }] }));
        });
        await liveSetup(page);
        await page.evaluate(() => window.openTab('charts', document.getElementById('nav-charts')));
        await page.waitForTimeout(300);
        const syms = () => page.$$eval('#chGrid .ch-card', cs => cs.map(c => c.dataset.sym));
        await openSpaces(page);
        await page.click('#chEdit');
        assert.equal(await page.isVisible('#chWiz'), true);
        // 1. назва й сітка 2×2
        await page.fill('#wzName', 'Скальп');
        await page.click('#wzBody [data-grid="2x2"]');
        // 2. підсвітка будь-якої формації
        await page.click('#wzNext');
        await page.check('input[name="wzForm"][value="any"]');
        // 3. фільтр «обсяг 24г від 2000 млн $»: лишаються BTC (9 млрд) і ETH (5 млрд)
        await page.click('#wzNext');
        await page.click('[data-add-filter]');
        await page.selectOption('#wzFilters [data-f="key"]', 'vol24');
        await page.fill('#wzFilters [data-f="min"]', '2000');
        // 4. два правила й пересортування лише кнопкою
        await page.click('#wzNext');
        await page.selectOption('[data-sort="0"]', 'spike');
        await page.selectOption('[data-sort="1"]', 'vol24');
        await page.selectOption('#wzResort', '-1');
        // 5–6. графік і EMA 20
        await page.click('#wzNext');
        await page.click('#wzNext');
        await page.check('[data-ema="20"]');
        await page.click('#wzSave');
        assert.equal(await page.isVisible('#chWiz'), false);
        assert.match(await page.textContent('#chSpaces .ch-on'), /Скальп/);
        assert.deepEqual((await syms()).sort(), ['BTCUSDT', 'ETHUSDT']);
        const saved = await page.evaluate(() => JSON.parse(localStorage.getItem('okavo_scope_charts_v1')));
        const sp = saved.spaces[saved.active];
        assert.equal(sp.cols, 2); assert.equal(sp.limit, 4);
        assert.deepEqual(sp.sorts, ['spike', 'vol24']); assert.equal(sp.resort, -1);
        assert.deepEqual(sp.filters, [{ key: 'vol24', min: 2000, max: null }]);
        assert.deepEqual(sp.ema, [20]); assert.equal(sp.formation, 'any');
        // кнопка «Пересортувати» видна, бо порядок заморожено
        assert.equal(await page.isVisible('#chResort'), true);
        // картка ETH підсвічена формацією
        assert.equal(await page.$eval('#chGrid .ch-card[data-sym="ETHUSDT"]', c => c.classList.contains('ch-form')), true);
        assert.match(await page.textContent('#chGrid .ch-card[data-sym="ETHUSDT"] [data-badge]'), /Сплеск обсягу/);
        assert.equal(await page.$eval('#chGrid .ch-card[data-sym="BTCUSDT"]', c => c.classList.contains('ch-form')), false);
        // нові метрики на картці
        assert.match(await page.textContent('#chGrid .ch-card[data-sym="ETHUSDT"] [data-m="corrBtc"]'), /%|—/);
    }, browser);

    await run('coins: big chart with the coin list, keyboard to switch coins and timeframes, open interest under the chart', async page => {
        const oiAsked = [];
        await page.route('**/futures/data/openInterestHist**', route => {
            oiAsked.push(route.request().url());
            const now = Date.now();
            return route.fulfill({ status: 200, contentType: 'application/json', headers: { 'access-control-allow-origin': '*' },
                body: JSON.stringify(Array.from({ length: 30 }, (_, i) => ({ timestamp: now - (30 - i) * 300000, sumOpenInterestValue: String(1e9 + i * 1e6) }))) });
        });
        await liveSetup(page);
        await page.evaluate(() => window.openTab('charts', document.getElementById('nav-charts')));
        await page.waitForTimeout(300);
        // ⤢ на картці відкриває «Монети» з цією монетою
        await page.click('#chGrid .ch-card[data-sym="ETHUSDT"] [data-coin]');
        assert.equal(await page.$eval('#view-coins', e => e.classList.contains('hidden')), false);
        assert.match(await page.textContent('#coSym'), /ETH/);
        assert.equal(await page.locator('#coBody tr[data-sym]').count(), 3);
        assert.equal(await page.locator('#coBody tr.co-on').getAttribute('data-sym'), 'ETHUSDT');
        // великий графік намальовано
        await page.waitForTimeout(300);
        const painted = await page.$eval('#coCharts canvas', cv => {
            const d = cv.getContext('2d').getImageData(0, 0, cv.width, cv.height).data;
            let n = 0; for (let i = 3; i < d.length; i += 4) if (d[i]) n++; return n;
        });
        assert.ok(painted > 200, 'canvas painted: ' + painted);
        // відкритий інтерес запитано для ETH
        assert.ok(oiAsked.some(u => u.includes('symbol=ETHUSDT')), JSON.stringify(oiAsked));
        assert.match(await page.textContent('#coOiInfo'), /\$/);
        // клавіатура: пробіл — наступна монета за списком (за обсягом 1г), Alt+2 — 5m
        await page.click('#coSym');
        await page.keyboard.press('Space');
        assert.notEqual(await page.locator('#coBody tr.co-on').getAttribute('data-sym'), 'ETHUSDT');
        await page.keyboard.press('Alt+Digit2');
        assert.equal(await page.$eval('#coTf [data-tf="5m"]', b => b.getAttribute('aria-pressed')), 'true');
        assert.equal(await page.$eval('#coCharts .ch-card', c => c.dataset.tf), '5m');
        // 4 графіки однієї монети
        await page.click('#coTf [data-quad]');
        assert.deepEqual(await page.$$eval('#coCharts .ch-card', cs => cs.map(c => c.dataset.tf)), ['1m', '5m', '15m', '4h']);
        // сортування за назвою і клік по рядку
        await page.click('#coHead [data-sort="symbol"]');
        assert.deepEqual(await page.$$eval('#coBody tr[data-sym]', t => t.map(r => r.dataset.sym)), ['1000PEPEUSDT', 'BTCUSDT', 'ETHUSDT']);
        await page.click('#coBody tr[data-sym="BTCUSDT"]');
        assert.match(await page.textContent('#coSym'), /BTC/);
        // на телефоні сторінка не прокручується вбік
        assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1));
    }, browser);

    await run('charts and screener fall back to Bybit when Binance Futures does not answer', async page => {
        await page.addInitScript(() => { window.WebSocket = class { constructor() {} close() {} }; });
        await page.route('**/fapi/v1/**', r => r.fulfill({ status: 451, body: '' }));
        await page.route('**/api/v3/**', r => r.abort());
        const now = Math.floor(Date.now() / 60000) * 60000;
        const ok = body => ({ status: 200, contentType: 'application/json', headers: { 'access-control-allow-origin': '*' }, body: JSON.stringify({ retCode: 0, retMsg: 'OK', result: body }) });
        await page.route('**/api.bybit.com/**', route => {
            const u = new URL(route.request().url());
            if (u.pathname.endsWith('/tickers')) return route.fulfill(ok({ list: [
                { symbol: 'BTCUSDT', lastPrice: '100', price24hPcnt: '0.02', turnover24h: '9e9', fundingRate: '0.0001' },
                { symbol: 'ETHUSDT', lastPrice: '100', price24hPcnt: '-0.01', turnover24h: '5e9', fundingRate: '-0.0001' }] }));
            const n = +u.searchParams.get('limit');
            const list = Array.from({ length: n }, (_, i) => { const t = now - i * 60000, c = 100 + Math.sin(i / 5); return [String(t), String(c), String(c + 0.4), String(c - 0.4), String(c), '10', '1000']; });
            return route.fulfill(ok({ list }));
        });
        await page.goto(PAGE); await page.waitForTimeout(900);
        assert.equal(await page.locator('#chGrid .ch-card').count(), 2);
        assert.match(await page.textContent('#chCount'), /Bybit/);
        assert.equal(await page.textContent('#topPrice'), '$100.000');                    // ціна BTC у шапці — з Bybit
        assert.equal(await page.textContent('#topChange'), '+2.00%');
    }, browser);

    // --- джерело OKX у скринері: знімок із гілки data (підроблений) ---
    const okxSnap = (ageMs = 60000) => ({
        ts: Date.now() - ageMs, ex: 'okx',
        coins: [
            { s: 'BTCUSDT', last: 60000, chg24h: -2.5, volUsd: 8e9, oiUsd: 1.8e9, fund: 0.0001 },
            { s: 'SOLUSDT', last: 150, chg24h: 4.2, volUsd: 2e9, oiUsd: 5e8, fund: -0.0002 },
            { s: 'XYZUSDT', last: 1, chg24h: 0.1, volUsd: 1e6, oiUsd: null, fund: null }
        ],
        walls: { BTCUSDT: { mid: 60000, bids: [{ px: 59900, usd: 500000, dist: -0.17 }], asks: [{ px: 60100, usd: 900000, dist: 0.17 }] } }
    });
    async function okxSetup(page, { snap = okxSnap(), status = 200 } = {}) {
        const hits = { n: 0, by: {} };
        await liveSetup(page);
        await page.route('**/raw.githubusercontent.com/**', route => {
            hits.n++;
            const ex = (new URL(route.request().url()).pathname.match(/\/data\/([a-z]+)\/latest\.json$/) || [])[1];
            hits.by[ex] = (hits.by[ex] || 0) + 1;
            return route.fulfill({ status, contentType: 'application/json', headers: { 'access-control-allow-origin': '*' }, body: JSON.stringify({ ...snap, ex }) });   // знімок завжди «своєї» біржі
        });
        return hits;
    }

    // --- вкладка «Плотності»: книги ордерів з підробленого fapi /depth ---
    const depthFixture = (wallQty) => {
        const bids = [], asks = [];
        for (let i = 0; i < 60; i++) { bids.push([(99.9 - i * 0.1).toFixed(2), '10']); asks.push([(100.1 + i * 0.1).toFixed(2), '10']); }
        asks[10][1] = String(wallQty);                       // стіна на 101.1 (≈ +1.1% від ціни)
        return { lastUpdateId: 1, T: 5, bids, asks };
    };
    async function densSetup(page, { status = 200, wallQty = 3000 } = {}) {
        await liveSetup(page);
        await page.route('**/fapi/v1/depth**', route => route.fulfill({
            status, contentType: 'application/json', headers: { 'access-control-allow-origin': '*' },
            body: status === 200 ? JSON.stringify(depthFixture(wallQty)) : '{}'
        }));
        await goTab(page, 'dens');
        for (let i = 0; i < 3; i++) await page.evaluate(() => window.densFeed.pollOnce());   // по колу: BTC, ETH, 1000PEPE
    }

    await run('density tab lists walls with size, distance, eat time and book depth', async page => {
        await densSetup(page);
        const rows = await page.$$eval('#dsBody tr[data-sym]', trs => trs.map(t => t.textContent.replace(/\s+/g, ' ')));
        assert.equal(rows.length, 3);
        assert.match(rows[0], /ПРОДАВЦІ/);
        assert.match(rows[0], /\$30[0-9.]*K/);              // 101.1 × 3000 ≈ $303.3K
        assert.match(rows[0], /×\d+/);
        assert.match(rows[0], /1\.\d\d%/);                   // відстань ≈ 1.1%
        assert.match(rows[0], /хв/);
        assert.match(rows[0], /±\d/);                        // глибина книги
        assert.equal(await page.textContent('#dsStatus'), 'Наживо');
    }, browser);

    // Книги інших бірж: Bybit, Bitget і Aster відповідають, OKX — помилка, на Gate й Hyperliquid монети немає
    async function booksSetup(page) {
        const lv = (p, sgn, wall) => Array.from({ length: 60 }, (_, i) => [String((p + sgn * (0.05 + i * 0.05)).toFixed(2)), i === 20 && wall ? '3000' : '10']);
        const send = (route, body, status = 200) => route.fulfill({ status, contentType: 'application/json', headers: { 'access-control-allow-origin': '*' }, body: JSON.stringify(body) });
        await page.route('**/v5/market/orderbook**', r => send(r, { retCode: 0, result: { b: lv(101, -1), a: lv(101, 1, true) } }));
        await page.route('**/mix/market/merge-depth**', r => send(r, { code: '00000', data: { bids: lv(100, -1), asks: lv(100, 1) } }));
        await page.route('**/fapi.asterdex.com/**', r => send(r, { bids: lv(100, -1), asks: lv(100, 1) }));
        await page.route('**/api.hyperliquid.xyz/**', r => send(r, null));
        await page.route('**/www.okx.com/**', r => send(r, {}, 503));
        await page.route('**/futures/usdt/tickers', r => send(r, []));
        await page.route('**/rest/v1/market_public**', r => send(r, /key=eq\.mexc/.test(r.request().url()) ? [{ updated_at: new Date().toISOString(), data: { at: Date.now(), coins: 28, walls: [{ symbol: 'BTCUSDT', side: 'bid', price: 79900, usd: 900000, ratio: 40, distPct: 0.2, eatMin: null, firstSeen: Date.now() - 120000, seenAt: Date.now() }] } }] : []));
    }

    await run('density tab: all exchanges at once, one column says whose wall it is, a failed exchange is named', async page => {
        await densSetup(page);
        await booksSetup(page);
        assert.equal(await page.isVisible('#dsEx'), false);
        await page.click('#dsSrc [data-src="all"]');
        await page.waitForFunction(() => [...document.querySelectorAll('#dsBody tr')].some(t => /Bybit/.test(t.textContent)), null, { timeout: 9000 });
        assert.match(await page.textContent('#dsHead'), /Біржа/);
        assert.match(await page.textContent('#dsBody'), /Binance/);
        await page.waitForFunction(() => /OKX \(HTTP 503\)/.test(document.getElementById('dsDetail').textContent), null, { timeout: 12000 });
        await page.selectOption('#dsEx', 'bybit');
        assert.doesNotMatch(await page.textContent('#dsBody'), /Binance/);
        assert.equal(await page.evaluate(() => JSON.parse(localStorage.getItem('cs_dens_v1')).ex), 'bybit');
        await page.selectOption('#dsEx', 'mexc');
        await page.waitForFunction(() => [...document.querySelectorAll('#dsBody tr')].some(t => /MEXC/.test(t.textContent)), null, { timeout: 5000 });
    }, browser);

    await run('density tab: size and distance filters narrow the list and are remembered', async page => {
        await densSetup(page);
        await page.fill('#dsMinUsd', '500');                 // $500K > $303K
        assert.equal((await page.$$('#dsBody tr[data-sym]')).length, 0);
        await page.fill('#dsMinUsd', '100');
        await page.fill('#dsMaxDist', '0.5');                // стіна на ≈ 1.1%
        assert.equal((await page.$$('#dsBody tr[data-sym]')).length, 0);
        await page.fill('#dsMaxDist', '2');
        assert.equal((await page.$$('#dsBody tr[data-sym]')).length, 3);
        await page.reload(); await page.waitForTimeout(300);
        assert.equal(await page.inputValue('#dsMinUsd'), '100');
    }, browser);

    await run('coins: chart tools like TradingView (lines, price scale, alert from the chart) and indicators', async page => {
        await page.route('**/futures/data/openInterestHist**', r => r.fulfill({ status: 200, contentType: 'application/json', headers: { 'access-control-allow-origin': '*' }, body: '[]' }));
        await liveSetup(page);
        await page.evaluate(() => window.openCoin('ETHUSDT'));
        await page.waitForTimeout(400);
        const card = page.locator('#coCharts .ch-card').first();
        const cv = card.locator('canvas');
        const box = await cv.boundingBox();
        // горизонтальна лінія: інструмент, клік на графіку — лінія збережена для ETH і інструмент вимкнувся
        await page.click('#coDraw [data-tool="hline"]');
        assert.equal(await card.getAttribute('data-tool'), 'hline');
        await page.mouse.click(box.x + box.width * 0.4, box.y + box.height * 0.4);
        const saved = await page.evaluate(() => JSON.parse(localStorage.getItem('okavo_scope_drawings_v1')));
        assert.equal(saved.ETHUSDT.length, 1); assert.equal(saved.ETHUSDT[0].type, 'h');
        assert.equal(await card.getAttribute('data-tool'), null);
        // тренд: два кліки
        await page.click('#coDraw [data-tool="trend"]');
        await page.mouse.click(box.x + box.width * 0.2, box.y + box.height * 0.6);
        await page.mouse.click(box.x + box.width * 0.6, box.y + box.height * 0.3);
        assert.equal(await page.evaluate(() => JSON.parse(localStorage.getItem('okavo_scope_drawings_v1')).ETHUSDT.length), 2);
        await page.click('#coDraw [data-act="undo"]');
        assert.equal(await page.evaluate(() => JSON.parse(localStorage.getItem('okavo_scope_drawings_v1')).ETHUSDT.length), 1);
        // шкала ціни: колесо над нею вмикає ручний масштаб, «A» повертає авто
        await page.mouse.move(box.x + box.width - 20, box.y + box.height * 0.5);
        await page.mouse.wheel(0, -200); await page.waitForTimeout(100);
        const manualRange = await page.evaluate(() => { const c = document.querySelector('#coCharts .ch-card canvas')._layout.L; return [c.min, c.max]; });
        await page.click('#coDraw [data-act="auto"]'); await page.waitForTimeout(100);
        const autoRange = await page.evaluate(() => { const c = document.querySelector('#coCharts .ch-card canvas')._layout.L; return [c.min, c.max]; });
        assert.ok(manualRange[1] - manualRange[0] < autoRange[1] - autoRange[0], JSON.stringify({ manualRange, autoRange }));
        // індикатори: RSI і MACD — дві панелі, третя (ATR) недоступна; налаштування збережено
        assert.equal(await page.isVisible('#coInd'), false);      // закрита панель не займає місця
        await page.click('#coDraw [data-act="ind"]');
        assert.equal(await page.isVisible('#coInd'), true);
        await page.check('#coInd input[data-ind="sma"][data-k="on"]');
        await page.check('#coInd input[data-ind="rsi"][data-k="on"]');
        await page.check('#coInd input[data-ind="macd"][data-k="on"]');
        assert.equal(await page.isDisabled('#coInd input[data-ind="atr"][data-k="on"]'), true);
        await page.fill('#coInd input[data-ind="sma"][data-k="period"]', '7');
        await page.dispatchEvent('#coInd input[data-ind="sma"][data-k="period"]', 'change');
        const ind = await page.evaluate(() => JSON.parse(localStorage.getItem('okavo_scope_indicators_v1')));
        assert.equal(ind.sma.on, true); assert.equal(ind.sma.period, 7); assert.equal(ind.rsi.on, true); assert.equal(ind.atr.on, false);
        assert.match(await page.textContent('#coDraw [data-act="ind"]'), /3/);
        const lay = await page.evaluate(() => { const c = document.querySelector('#coCharts .ch-card canvas'); return { mainH: c._layout.mainH, h: c.clientHeight, big: c.classList.contains('co-has-panes') }; });
        assert.ok(lay.big && lay.mainH < lay.h - 90, JSON.stringify(lay));
        // своя формула: помилка пояснюється, правильна малюється на графіку й переживає перезавантаження налаштувань
        await page.fill('#coInd input[data-ind="own1"][data-k="text"]', 'highest(high, x)');
        await page.dispatchEvent('#coInd input[data-ind="own1"][data-k="text"]', 'change');
        assert.match(await page.textContent('#coInd .co-ind-err'), /невідоме слово «x»/);
        assert.equal(await page.isDisabled('#coInd input[data-ind="own1"][data-k="on"]'), true);      // дві панелі вже зайняті
        await page.selectOption('#coInd select[data-ind="own1"]', 'overlay');
        await page.fill('#coInd input[data-ind="own1"][data-k="text"]', 'highest(high, 20)');
        await page.check('#coInd input[data-ind="own1"][data-k="on"]');
        assert.equal(await page.locator('#coInd .co-ind-err').count(), 0);
        assert.deepEqual(await page.evaluate(() => JSON.parse(localStorage.getItem('okavo_scope_indicators_v1')).own1), { on: true, text: 'highest(high, 20)', where: 'overlay' });
        assert.match(await page.textContent('#coDraw [data-act="ind"]'), /4/);
        // готовий індикатор стає у вільну формулу, код іншого — вставляється, пошкоджений відхиляється
        await page.selectOption('#coIndTpl', { label: 'Середня Галла (HMA 20)' });
        assert.match(await page.textContent('#coInd .co-ind-msg'), /Формула 2: додано\./);
        await page.fill('#coIndCode', 'scope1|pane|volume / sma(volume, 20)'); await page.click('#coInd [data-act="indadd"]');
        assert.match(await page.textContent('#coInd .co-ind-msg'), /Формула 3: додано, але не ввімкнено/);
        await page.fill('#coIndCode', 'scope1|pane|alert(1)'); await page.click('#coInd [data-act="indadd"]');
        assert.match(await page.textContent('#coInd .co-ind-msg'), /Не додано: невідоме слово «alert»/);
        await page.click('#coInd [data-act="indcode"][data-id="own3"]');
        assert.equal(await page.inputValue('#coIndCode'), 'scope1|pane|volume / sma(volume, 20)');
        if (process.env.SHOTS) { const vp = page.viewportSize(); await page.setViewportSize({ width: 360, height: 800 }); await page.locator('#coInd .co-ind-help').scrollIntoViewIfNeeded(); await page.waitForTimeout(300); await page.screenshot({ path: `${process.env.SHOTS}/formula.png` }); assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)); await page.setViewportSize(vp); await page.waitForTimeout(300); }
        // алерт з графіка: заповнює серверну форму «ціна перетне» для ETH і відкриває «Алерти», нічого не зберігає
        await page.click('#coDraw [data-tool="alert"]');
        await cv.evaluate(e => e.scrollIntoView({ block: 'start' }));      // на телефоні інструменти під графіком
        const box2 = await cv.boundingBox();                 // панелі індикаторів збільшили графік
        await page.mouse.click(box2.x + box2.width * 0.4, box2.y + 30);
        assert.equal(await page.$eval('#view-alerts', e => e.classList.contains('hidden')), false);
        assert.equal(await page.inputValue('#saType'), 'price_cross');
        assert.equal(await page.inputValue('#saSyms'), 'ETH');
        assert.ok(Number(await page.inputValue('#sa_price')) > 0);
    }, browser);

    await run('coins: extra columns are picked and stored, a new timeframe loads, the chart is saved as PNG', async page => {
        await liveSetup(page);
        await page.evaluate(() => window.openTab('coins'));
        await page.waitForSelector('#coBody tr[data-sym]');
        assert.match(await page.textContent('#coColsCount'), /^21 з 8\d$/);
        await page.click('.co-side summary:has(#coColsCount)');
        await page.check('#coCols [data-col="rng60"]');
        assert.equal(await page.locator('#coHead [data-sort="rng60"]').count(), 1);
        await page.uncheck('#coCols [data-col="price"]');
        assert.equal(await page.locator('#coHead [data-sort="price"]').count(), 0);
        assert.equal(await page.evaluate(() => JSON.parse(localStorage.getItem('okavo_scope_coins_v1')).cols.includes('rng60')), true);
        await page.click('#coCols [data-cols="all"]');
        assert.equal(await page.locator('#coHead th').count(), await page.evaluate(() => window.CoinsCore.ALL_COLS.length + 1));
        await page.click('#coCols [data-cols="base"]');
        await page.click('#coTf [data-tf="3m"]');
        assert.equal(await page.$eval('#coCharts .ch-card', c => c.dataset.tf), '3m');
        await page.waitForTimeout(200);
        const [file] = await Promise.all([page.waitForEvent('download'), page.click('#coDraw [data-act="shot"]')]);
        assert.match(file.suggestedFilename(), /^[A-Z0-9]+USDT-3m-.*\.png$/);
        await page.click('#coSym');
        const [byKey] = await Promise.all([page.waitForEvent('download'), page.keyboard.press('KeyS')]);
        assert.ok(byKey);
    }, browser);

    await run('coins: «На лінію» opens the alert form with the last trend line and saves nothing', async page => {
        await liveSetup(page);
        await page.evaluate(() => window.openTab('coins'));
        await page.waitForSelector('#coDraw [data-act="tralert"]');
        assert.equal(await page.isDisabled('#coDraw [data-act="tralert"]'), true);
        const sym = await page.evaluate(() => window.coinsSymbol());
        const now = Date.now();
        await page.evaluate(([s, t]) => localStorage.setItem('okavo_scope_drawings_v1', JSON.stringify({ [s]: [{ type: 't', t1: t - 3600e3, p1: 100, t2: t - 7200e3, p2: 90 }] })), [sym, now]);
        await page.reload();
        await page.evaluate(() => window.openTab('coins'));
        await page.waitForFunction(() => !document.querySelector('#coDraw [data-act="tralert"]').disabled);
        await page.click('#coDraw [data-act="tralert"]');
        assert.equal(await page.inputValue('#saType'), 'trend_cross');
        assert.equal(await page.inputValue('#saSyms') + 'USDT', sym);
        assert.deepEqual([await page.inputValue('#sa_p1'), await page.inputValue('#sa_p2')], ['90', '100'], 'раніша точка — перша');
        const t1 = await page.evaluate(() => new Date(document.getElementById('sa_t1').value).getTime());
        assert.ok(Math.abs(t1 - (now - 7200e3)) < 1000);
    }, browser);

    await run('blacklist: one list hides coins in the screener and densities and survives a reload', async page => {
        await liveSetup(page);
        await page.waitForSelector('#chGrid .ch-card');
        const syms = () => page.$$eval('#chGrid .ch-card', els => els.map(e => e.dataset.sym || e.dataset.symbol));
        const before = await syms();
        assert.ok(before.length > 1, JSON.stringify(before));
        await page.evaluate(s => { const i = document.querySelector('#view-charts [data-blacklist]'); i.value = s.replace('USDT', '').toLowerCase(); i.dispatchEvent(new Event('change')); }, before[0]);
        assert.ok(!(await syms()).includes(before[0]));
        assert.equal(await page.inputValue('#view-dens [data-blacklist]'), before[0].replace('USDT', ''));
        await page.reload(); await page.waitForSelector('#chGrid .ch-card');
        assert.ok(!(await syms()).includes(before[0]));
    }, browser);

    await run('screener like Digash: phone sheets and bottom menu, desktop «Ще» menu, header toggle, updates and docs pages', async page => {
        await liveSetup(page);
        await page.waitForTimeout(300);
        // телефон: аркуш просторів відкривається кнопкою з назвою й закривається вибором простору
        await page.click('#chSpaceBtn');
        assert.equal(await page.isVisible('#chPanel'), true);
        await page.click('#chSpaces [data-space="1"]');
        assert.equal(await page.isVisible('#chPanel'), false);
        assert.equal(await page.textContent('#chSpaceName'), 'Обсяг');
        // «Ще» на телефоні: розділ і теми
        await page.click('#mNav [data-more]');
        assert.equal(await page.locator('#moreThemes [data-theme-id]').count(), 12);
        await page.click('#moreSheet [data-tab="updates"]');
        assert.equal(await page.isVisible('#view-updates'), true);
        assert.equal(await page.isVisible('#moreSheet'), false);
        assert.equal(await page.getAttribute('#mNav [data-more]', 'class'), 'is-on');
        // компʼютер: верхнє меню з «Ще», без нижнього меню й панелі знизу
        await page.setViewportSize({ width: 1280, height: 800 }); await page.waitForTimeout(200);
        assert.equal(await page.isVisible('#mNav'), false);
        await page.click('#navMore');
        await page.click('#navMoreMenu [data-tab="docs"]');
        assert.equal(await page.isVisible('#view-docs'), true);
        assert.equal(await page.$eval('#navMore', b => b.classList.contains('gold-btn')), true);
        await page.click('#nav-charts');
        assert.equal(await page.isVisible('#chDock'), false);
        assert.equal(await page.isVisible('#chSpaces'), true);
        await page.click('#chHeads');
        assert.equal(await page.$eval('#chGrid', g => g.classList.contains('ch-heads')), true);
        await page.click('#chSync');
        assert.equal((await page.evaluate(() => JSON.parse(localStorage.getItem('okavo_scope_charts_v1')))).sync, true);
        await page.click('#chFold');
        assert.equal(await page.isVisible('#chSpaces'), false);
        await page.click('#chFold');
        assert.equal(await page.isVisible('#chSpaces'), true);
    }, browser);

    await run('themes: the profile menu switches the palette, keeps it after reload and recolours the browser bar', async page => {
        await page.route('**/api/v3/**', r => r.abort());
        await page.goto(PAGE); await page.waitForTimeout(300);
        const bg = () => page.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue('--bg').trim());
        assert.equal(await bg(), '#0E0F11');
        await page.click('#pfBtn');
        assert.equal(await page.locator('#pfThemes [data-theme-id]').count(), 12);
        await page.click('#pfThemes [data-theme-id="light"]');
        assert.equal(await page.getAttribute('html', 'data-theme'), 'light');
        assert.equal(await bg(), '#F5F7FB');
        assert.equal(await page.getAttribute('meta[name="theme-color"]', 'content'), '#F5F7FB');
        await page.reload(); await page.waitForTimeout(300);
        assert.equal(await page.getAttribute('html', 'data-theme'), 'light');
        await page.click('#pfBtn');
        await page.click('#pfThemes [data-theme-id="dark"]');
        assert.equal(await page.getAttribute('html', 'data-theme'), null);
        assert.equal(await bg(), '#0E0F11');
    }, browser);

    await run('looks: «Вигляд» switches three phone layouts and is remembered; walls, list rows and the small order book follow it', async page => {
        await densSetup(page);
        const look = () => page.getAttribute('html', 'data-look');
        const pick = async id => { await page.click('#mNav [data-more]'); await page.click(`#moreLooks [data-look-id="${id}"]`); await page.waitForLoadState('load'); await page.waitForTimeout(900); };
        const walls = async () => { await goTab(page, 'dens'); for (let i = 0; i < 3; i++) await page.evaluate(() => window.densFeed.pollOnce()); };
        const noSideScroll = () => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth);
        assert.equal(await look(), 'terminal');
        await walls();
        assert.ok(await page.locator('#dsLook .dl-row').count() > 0, 'terminal: ladder');
        await pick('feed');
        assert.equal(await look(), 'feed');
        await walls();
        assert.ok(await page.locator('#dsLook .dl-wall').count() > 0, 'feed: cards');
        await goTab(page, 'charts'); await page.waitForTimeout(400);
        await page.locator('#chGrid .ch-card').first().click({ position: { x: 200, y: 30 } });       // увесь рядок відкриває монету
        assert.equal(await page.$eval('#view-coins', e => e.classList.contains('hidden')), false);
        await pick('grid');
        assert.equal(await look(), 'grid');
        await goTab(page, 'charts'); await page.waitForTimeout(400);
        const xs = await page.$$eval('#chGrid .ch-card', c => c.slice(0, 2).map(e => e.getBoundingClientRect().top));
        assert.equal(xs[0], xs[1], 'grid: two cards in a row');
        for (const w of [390, 360]) { await page.setViewportSize({ width: w, height: 800 }); await page.waitForTimeout(200); assert.ok(await noSideScroll(), 'scroll at ' + w); }
        await walls();
        assert.ok(await page.locator('#dsLook button.dl-heat').count() > 0, 'grid: heat map');
        await goTab(page, 'coins'); await page.waitForTimeout(400);
        await page.waitForSelector('#coBook:not([hidden]) > div', { timeout: 8000 });
        assert.ok(await noSideScroll());
    }, browser);

    await run('density: a row click opens that coin on the big chart in «Монети»', async page => {
        await densSetup(page);
        assert.ok(await page.evaluate(() => window.densFeed.forSymbol('BTCUSDT').length) > 0);
        await page.click('#dsBody tr[data-sym="1000PEPEUSDT"]');
        assert.equal(await page.$eval('#view-coins', e => e.classList.contains('hidden')), false);
        assert.equal(await page.evaluate(() => window.coinsSymbol()), '1000PEPEUSDT');
    }, browser);

    await run('density map: circles around the price instead of the table, remembered; walls and levels on the chart grid', async page => {
        await densSetup(page);
        await page.click('#dsMode [data-mode="map"]');
        assert.equal(await page.isVisible('#dsMapWrap'), true);
        assert.equal(await page.isVisible('#dsTableWrap'), false);
        const painted = await page.$eval('#dsMap', cv => {
            const d = cv.getContext('2d').getImageData(0, 0, cv.width, cv.height).data;
            let n = 0; for (let i = 3; i < d.length; i += 4) if (d[i]) n++; return n;
        });
        assert.ok(painted > 500, 'map painted: ' + painted);
        await page.reload(); await page.waitForTimeout(300);
        await goTab(page, 'dens');
        assert.equal(await page.isVisible('#dsMapWrap'), true);
        // у сітці «Графіків» плотності й рівні малюються без помилок (run() перевіряє pageerror)
        await page.evaluate(() => window.openTab('charts', document.getElementById('nav-charts')));
        await page.evaluate(() => window.densFeed.pollOnce());
        await page.waitForTimeout(200);
        assert.ok(await page.locator('#chGrid .ch-card').count() > 0);
    }, browser);

    await run('density tab shows a pause when Binance rate-limits (HTTP 429)', async page => {
        await densSetup(page, { status: 429 });
        assert.equal(await page.textContent('#dsStatus'), 'Ліміт Binance: пауза');
        assert.equal((await page.$$('#dsBody tr[data-sym]')).length, 0);
    }, browser);

    await run('density polling stays idle while neither densities nor chart are on screen', async page => {
        let depthCalls = 0;
        await liveSetup(page);
        await page.route('**/fapi/v1/depth**', route => { depthCalls++; return route.abort(); });
        await page.evaluate(() => window.openTab('alerts'));      // на «Алертах» плотностей немає
        await page.evaluate(() => window.densFeed.pollOnce());
        assert.equal(depthCalls, 0);
    }, browser);

    await run('tab is kept in the URL hash and a #dens link opens that tab', async page => {
        await page.route('**/api/v3/**', r => r.abort());
        await page.route('**/fapi/v1/**', r => r.abort());
        await page.goto(PAGE + '#dens'); await page.waitForTimeout(500);
        assert.equal(await page.$eval('#view-dens', e => e.classList.contains('hidden')), false);
        assert.equal(await page.$eval('#view-charts', e => e.classList.contains('hidden')), true);
        await goTab(page, 'alerts');
        assert.match(await page.evaluate(() => location.hash), /#alerts/);
        // старі посилання на прибрані вкладки ведуть на «Скринер»
        await page.goto(PAGE + '?old#terminal'); await page.waitForTimeout(300);
        assert.equal(await page.$eval('#view-charts', e => e.classList.contains('hidden')), false);
    }, browser);

    // --- вкладка «Формації»: пробій на останній закритій свічці BTC ---
    const nowMin = () => Math.floor(Date.now() / 60000) * 60000;
    // --- серверний збирач ринку (функція market): плотності й формації, зібрані, поки сторінку було закрито ---
    async function marketSetup(page, o) {
        await liveSetup(page);
        const asked = [];
        await page.route('**/ozffbhmfyoerdiosbfqq.supabase.co/rest/v1/**', route => {
            const u = new URL(route.request().url());
            asked.push(decodeURIComponent(u.pathname + u.search));
            const headers = { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*' };
            if (o.down) return route.fulfill({ status: 500, contentType: 'application/json', headers, body: '{"message":"сервер відпочиває"}' });
            const key = (u.searchParams.get('key') || '').replace('eq.', '');
            const body = u.pathname.endsWith('/formation_signals') ? o.list || [] : o[key] ? [{ data: o[key], updated_at: new Date().toISOString() }] : [];
            return route.fulfill({ contentType: 'application/json', headers, body: JSON.stringify(body) });
        });
        return asked;
    }
    const noSideScroll = page => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth);
    const srvDens = at => ({ at, since: at - 864e5, coins: 40, cover: { BTCUSDT: [0.4, 0.5] }, walls: [
        { symbol: 'BTCUSDT', side: 'bid', price: 59900, qty: 20, usd: 1198000, ratio: 40, distPct: 0.17, eatMin: 1.2, firstSeen: at - 5 * 36e5, seenAt: at },
        { symbol: 'SOLUSDT', side: 'ask', price: 151, qty: 2000, usd: 302000, ratio: 12, distPct: 0.6, eatMin: 14, firstSeen: at - 9 * 6e4, seenAt: at }] });

    await run('market server: densities collected while the page was closed show their real age, table and map, choice is remembered', async page => {
        await marketSetup(page, { dens: srvDens(Date.now()) });
        await goTab(page, 'dens');
        await page.click('#dsSrc [data-src="server"]');
        await page.waitForSelector('#dsBody tr[data-sym="SOLUSDT"]');
        const btc = await page.$eval('#dsBody tr[data-sym="BTCUSDT"]', tr => tr.textContent.replace(/\s+/g, ' '));
        assert.match(btc, /ПОКУПЦІ/); assert.match(btc, /5 год/); assert.match(btc, /±0\.40%/);
        assert.equal(await page.textContent('#dsStatus'), 'Сервер');
        assert.match(await page.textContent('#dsCount'), /2 плотностей · Bybit, сервер 24\/7/);
        await page.click('#dsMode [data-mode="map"]');
        assert.equal(await page.isVisible('#dsMap'), true);
        await page.reload(); await page.waitForTimeout(1800);
        assert.equal(await page.getAttribute('#dsSrc [data-src="server"]', 'aria-pressed'), 'true');
        assert.match(await page.textContent('#dsCount'), /^2 плотностей/);
        assert.ok(await noSideScroll(page), 'без горизонтальної прокрутки');
        if (process.env.SHOT) { await page.click('#dsMode [data-mode="table"]'); await page.screenshot({ path: process.env.SHOT + '/ms-dens.png' }); }
    }, browser);

    await run('market server: stale snapshot and server failure are said plainly', async page => {
        const o = { dens: srvDens(Date.now() - 20 * 6e4) };
        await marketSetup(page, o);
        await goTab(page, 'dens');
        await page.click('#dsSrc [data-src="server"]');
        await page.waitForSelector('#dsBody tr[data-sym]');
        assert.equal(await page.textContent('#dsStatus'), 'Застаріло');
        assert.match(await page.textContent('#dsDetail'), /не оновлював плотності 20 хв/);
        o.down = true;
        await page.click('#dsSrc [data-src="live"]');
        await page.click('#dsSrc [data-src="server"]');
        await page.waitForFunction(() => /сервер відпочиває/.test(document.getElementById('dsDetail').textContent), null, { timeout: 15000 });
        assert.equal(await page.textContent('#dsStatus'), 'Помилка');
    }, browser);

    await run('market server: formation stats and signals come from the server, filters go to the query, local history stays', async page => {
        const now = Date.now(), row = { style: 'all', type: 'bos', days: 7, n: 120, open: 3, unknown: 0, wins: 30, losses: 60, expired: 27, avg_r: 0.1, avg_net_r: -0.35 };
        const asked = await marketSetup(page, { fstats: { at: now, since: now - 3 * 864e5, rows: [row, { ...row, style: 'mid', n: 44 }] },
            list: [{ id: 'z', symbol: 'SOLUSDT', type: 'bos', side: 'short', style: 'mid', t: now - 6e5, entry: 150, stop: 151, take: 148, status: 'win', r: 2 }] });
        const local = { id: 'l', symbol: 'BTCUSDT', type: 'pin', side: 'long', time: now, entry: 10, stop: 9, take: 12, status: 'open', r: null };
        await page.evaluate(sig => localStorage.setItem('cs_form_v1', JSON.stringify({ signals: [sig] })), local);
        await page.reload(); await goTab(page, 'form');
        assert.equal((await page.$$('#fmBody tr[data-sym="BTCUSDT"]')).length, 1);
        await page.click('#fmSrc [data-src="server"]');
        await page.waitForSelector('#fmBody tr[data-sym="SOLUSDT"]');
        assert.match(await page.textContent('#fmStats'), /Злам структури—120 \(3 відкр\.\) · 33% · \+0\.1R \(нетто -0\.[34]R\)/);
        assert.match(await page.textContent('#fmServer'), /Сервер збирає формації з .*зберігає 31 день/);
        assert.equal(await page.isVisible('#fmClear'), false); assert.equal(await page.isVisible('#fmStyles'), false);
        await page.selectOption('#fmStyle', 'mid'); await page.selectOption('#fmType', 'bos');
        await page.waitForTimeout(300);
        assert.ok(asked.some(x => /formation_signals.*type=eq\.bos.*style=eq\.mid/.test(x)), asked.slice(-1)[0]);
        assert.match(await page.textContent('#fmStats'), /Злам структури—44/);
        assert.ok(await noSideScroll(page), 'без горизонтальної прокрутки');
        if (process.env.SHOT) await page.screenshot({ path: process.env.SHOT + '/ms-form.png' });
        await page.selectOption('#fmType', 'all'); await page.selectOption('#fmStyle', 'all'); await page.click('#fmSrc [data-src="local"]');
        assert.equal((await page.$$('#fmBody tr[data-sym="BTCUSDT"]')).length, 1); assert.equal(await page.isVisible('#fmClear'), true);
    }, browser);

    const breakoutKlines = (now) => (symbol) => {
        if (symbol !== 'BTCUSDT') return null;
        return Array.from({ length: 130 }, (_, i) => {
            const t = now - (129 - i) * 60000;
            if (i === 128) return [t, 100, 101.1, 100, 101, 10, t + 59999, 5000];     // закрита свічка пробою рівня 100.2
            if (i === 129) return [t, 101, 101.2, 100.9, 101.1, 10, t + 59999, 500];  // поточна, ще формується
            return [t, 100, 100.2, 99.8, 100, 10, t + 59999, 1000];
        });
    };
    const klineMsg = (t, o, h, l, c, q) => JSON.stringify({ stream: 'btcusdt@kline_1m', data: { s: 'BTCUSDT', k: { t, o: String(o), h: String(h), l: String(l), c: String(c), v: '1', q: String(q) } } });

    await run('formations tab shows a breakout found on the last closed candle and counts it in stats', async page => {
        const now = nowMin();
        await liveSetup(page, { kl: breakoutKlines(now) });
        await page.evaluate(() => window.formationsScan());
        await goTab(page, 'form');
        await page.selectOption('#fmType', 'breakout');
        const row = await page.$eval('#fmBody tr[data-sym="BTCUSDT"]', tr => tr.textContent.replace(/\s+/g, ' '));
        assert.match(row, /Пробій рівня · 1m/);
        assert.match(row, /LONG/);
        assert.match(row, /відкрита/);
        assert.match(await page.textContent('#fmStats'), /Пробій рівня\s*1/);
        // той самий вихід із вузького боксу з обсягом — ще й «Вихід із проторговки»; інші монети — без сигналів
        await page.selectOption('#fmType', 'all');
        const syms = await page.$$eval('#fmBody tr[data-sym]', trs => trs.map(t => t.dataset.sym + ':' + t.children[2].textContent));
        assert.deepEqual(syms.sort(), ['BTCUSDT:Вихід із проторговки · 1m', 'BTCUSDT:Пробій рівня · 1m']);
        // стиль 5m на цих даних мовчить: 130 хвилинних свічок дають лише 26 п'ятихвилинних
        await page.selectOption('#fmStyle', 'mid');
        assert.equal((await page.$$('#fmBody tr[data-sym]')).length, 0);
    }, browser);

    await run('formations: take hit on later candles is recorded as a win and the history survives a reload', async page => {
        const now = nowMin();
        await liveSetup(page, { kl: breakoutKlines(now) });
        await page.evaluate(() => window.formationsScan());
        await page.evaluate(([a, b]) => {
            const ws = window.__sockets[0];
            ws.onmessage({ data: a });                                                    // поточна свічка сягнула тейку (≈103)
            ws.onmessage({ data: b });                                                    // нова хвилина → попередня стала закритою
            window.formationsScan();
        }, [klineMsg(now, 101, 103.6, 100.9, 103.4, 900), klineMsg(now + 60000, 103.4, 103.5, 103.2, 103.3, 400)]);
        await goTab(page, 'form');
        assert.match(await page.$eval('#fmBody tr[data-sym="BTCUSDT"]', tr => tr.textContent), /\+2\.0R/);
        assert.ok(await page.locator('#fmBody tr[data-sym="BTCUSDT"] svg[data-ic="check"]').count() >= 1);      // ✅ показано значком
        assert.match(await page.textContent('#fmStats'), /Пробій рівня\s*1\s*·\s*100%\s*·\s*\+2\.0R/);
        await page.reload(); await page.waitForTimeout(400);
        assert.equal(await page.$eval('#view-form', e => e.classList.contains('hidden')), false);   // вкладка з URL-хешу
        assert.ok(await page.locator('#fmBody tr[data-sym="BTCUSDT"] svg[data-ic="check"]').count() >= 1);
    }, browser);

    await run('formations: corrupted saved history is discarded without breaking the page', async page => {
        await page.addInitScript(() => localStorage.setItem('cs_form_v1', JSON.stringify({ signals: [{ id: 5 }, null, 'x', { id: 'ok', type: 'nope' }], type: 'weird' })));
        await page.route('**/api/v3/**', r => r.abort());
        await page.route('**/fapi/v1/**', r => r.abort());
        await page.goto(PAGE + '#form'); await page.waitForTimeout(500);
        assert.match(await page.textContent('#fmBody'), /Поки що формацій не знайдено/);
        assert.equal(await page.inputValue('#fmType'), 'all');
    }, browser);

    await run('formations: filters (open only, type) work and the history can be cleared', async page => {
        const now = nowMin();
        await liveSetup(page, { kl: breakoutKlines(now) });
        await page.evaluate(() => window.formationsScan());
        await goTab(page, 'form');
        await page.selectOption('#fmType', 'surge');
        assert.equal((await page.$$('#fmBody tr[data-sym]')).length, 0);
        await page.selectOption('#fmType', 'breakout');
        await page.check('#fmOpen');
        assert.equal((await page.$$('#fmBody tr[data-sym]')).length, 1);
        page.once('dialog', d => d.accept());
        await page.click('#fmClear');
        assert.equal((await page.$$('#fmBody tr[data-sym]')).length, 0);
    }, browser);

    // --- вкладка «Торгівля»: УСІ запити до Supabase підроблено; реальних викликів біржі немає ---
    const SB_HOST = 'ozffbhmfyoerdiosbfqq.supabase.co';
    const SB_KEY_NAME = 'sb-ozffbhmfyoerdiosbfqq-auth-token';
    const b64u = o => Buffer.from(JSON.stringify(o)).toString('base64url');
    const fakeSession = (aal, factors) => ({
        access_token: `${b64u({ alg: 'HS256', typ: 'JWT' })}.${b64u({ sub: 'u1', aal, amr: [], role: 'authenticated', exp: 4102444800 })}.sig`,
        refresh_token: 'r', expires_at: 4102444800, expires_in: 3600, token_type: 'bearer',
        user: { id: 'u1', aud: 'authenticated', role: 'authenticated', email: 'me@example.com', factors, app_metadata: {}, user_metadata: {}, created_at: '2026-01-01T00:00:00Z' }
    });
    const VERIFIED = [{ id: 'f1', status: 'verified', factor_type: 'totp' }];
    const CORS = { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'access-control-allow-methods': '*' };
    const ACTIVE = { id: 'c1', exchange: 'bybit', status: 'active', key_hint: 'ab12', can_trade: true, last_checked_at: null };
    const LINK_RE = /^cs[0-9a-f]{20}$/;

    // session: сесія в localStorage (null — не ввійшли); afterLogin/afterVerify — що поверне сервер входу
    async function tradeSetup(page, { session = fakeSession('aal2', VERIFIED), conns = [ACTIVE], fn, afterLogin = fakeSession('aal1', []), afterVerify = fakeSession('aal2', VERIFIED), url: pageUrl = PAGE } = {}) {
        const calls = { exchange: [], auth: [], rest: [], rpc: [], conns };
        await page.addInitScript(([key, s]) => {
            window.WebSocket = class { close() {} };
            if (s) localStorage.setItem(key, s);
        }, [SB_KEY_NAME, session ? JSON.stringify(session) : null]);
        await page.route('**/api/v3/**', r => r.abort());
        await page.route('**/fapi/v1/**', r => r.abort());
        await page.route(`**/${SB_HOST}/**`, async route => {
            const req = route.request(), url = new URL(req.url());
            const json = (status, body) => route.fulfill({ status, contentType: 'application/json', headers: CORS, body: JSON.stringify(body) });
            const body = () => { try { return JSON.parse(req.postData() || '{}'); } catch (e) { return {}; } };
            if (req.method() === 'OPTIONS') return route.fulfill({ status: 200, headers: CORS });
            const p = url.pathname;
            if (p.startsWith('/auth/v1/')) {
                calls.auth.push({ path: p, body: body() });
                if (p === '/auth/v1/token' || p === '/auth/v1/signup') return json(200, afterLogin);
                if (p === '/auth/v1/user') return json(200, (afterLogin || fakeSession('aal1', [])).user);
                if (p === '/auth/v1/factors') return json(200, { id: 'f2', type: 'totp', totp: { qr_code: '<svg xmlns="http://www.w3.org/2000/svg"/>', secret: 'JBSWY3DPEHPK3PXP', uri: 'otpauth://x' } });
                if (p.endsWith('/challenge')) return json(200, { id: 'ch1', expires_at: 4102444800 });
                if (p.endsWith('/verify')) return json(200, afterVerify);
                if (p === '/auth/v1/logout') return route.fulfill({ status: 204, headers: CORS });
                return json(400, { error: 'unexpected auth call' });
            }
            if (p.startsWith('/rest/v1/rpc/')) {
                const name = p.split('/').pop();
                calls.rpc.push({ name, body: body() });
                if (name === 'ex_save') { calls.conns = [{ ...ACTIVE, status: 'pending', can_trade: false }]; return json(200, 'c1'); }
                if (name === 'ex_delete') { calls.conns = []; return json(200, null); }
                return json(404, {});
            }
            if (p.startsWith('/rest/v1/exchange_connections')) { calls.rest.push('exchange_connections'); return json(200, calls.conns); }
            if (p === '/functions/v1/exchange') {
                const b = body();
                calls.exchange.push(b);
                const r = (fn && fn(b)) || { status: 200, json: { ok: true, positions: [], order: null, canTrade: true, wallet: 1000, available: 900, unrealized: 5 } };
                if (r.delay) await new Promise(res => setTimeout(res, r.delay));
                if (r.abort) return route.abort();
                if (r.raw !== undefined) return route.fulfill({ status: r.status, contentType: 'text/html', headers: CORS, body: r.raw });
                return json(r.status, r.json);
            }
            return json(404, {});
        });
        await page.goto(pageUrl + '#trade'); await page.waitForTimeout(700);
        return calls;
    }
    const acceptDialogs = (page, store) => page.on('dialog', d => { store.push(d.message()); d.accept(); });

    // --- вкладка «Бот»: серверний бот Scope; запити до Supabase підроблено, біржі не викликаються ---
    async function botRoutes(page, { row = null, trades = [], events = [], setups = [], facts = false } = {}) {
        const saved = [];
        if (row) { row.bot_id = row.bot_id || 1; row.name = row.name || 'Бот 1'; }
        await page.route(`**/${SB_HOST}/rest/v1/bot_account**`, r => r.fulfill({ status: 200, contentType: 'application/json', headers: CORS, body: JSON.stringify([{ max_open: 3, loss_pct: 3 }]) }));
        if (!facts) await page.route(`**/${SB_HOST}/rest/v1/market_facts**`, r => r.fulfill({ status: 200, contentType: 'application/json', headers: CORS, body: '[]' }));
        await page.route(`**/${SB_HOST}/rest/v1/bot_setups**`, r => r.fulfill({ status: 200, contentType: 'application/json', headers: CORS, body: JSON.stringify(setups) }));
        await page.route(`**/${SB_HOST}/rest/v1/bot_events**`, r => r.fulfill({ status: 200, contentType: 'application/json', headers: CORS, body: JSON.stringify(events) }));
        await page.route(`**/${SB_HOST}/rest/v1/rpc/bot_resume`, r => {
            if (r.request().method() === 'OPTIONS') return r.fulfill({ status: 200, headers: CORS });
            saved.push({ resume: true });
            return r.fulfill({ status: 200, contentType: 'application/json', headers: CORS, body: 'null' });
        });
        await page.route(`**/${SB_HOST}/rest/v1/bot_settings**`, r => r.fulfill({ status: 200, contentType: 'application/json', headers: CORS, body: JSON.stringify(row ? [row] : []) }));
        await page.route(`**/${SB_HOST}/rest/v1/bot_trades**`, r => r.fulfill({ status: 200, contentType: 'application/json', headers: CORS, body: JSON.stringify(trades) }));
        await page.route(`**/${SB_HOST}/rest/v1/rpc/bot_save`, r => {
            if (r.request().method() === 'OPTIONS') return r.fulfill({ status: 200, headers: CORS });
            saved.push(JSON.parse(r.request().postData() || '{}'));
            return r.fulfill({ status: 200, contentType: 'application/json', headers: CORS, body: 'null' });
        });
        return saved;
    }

    await run('coins: second candles come from trades of the open coin only and stop when the chart is closed', async page => {
        await liveSetup(page);
        const T0 = Math.floor(Date.now() / 1000) * 1000 - 400e3, asked = [];
        const tr = (a, t, p) => ({ a, T: t, p: String(p), q: '2', m: a % 2 === 0 });
        await page.route('**/fapi/v1/aggTrades**', r => { asked.push(r.request().url()); return r.fulfill({ status: 200, contentType: 'application/json', headers: { 'access-control-allow-origin': '*' }, body: JSON.stringify(Array.from({ length: 400 }, (_, i) => tr(i + 1, T0 + i * 1000, 100 + Math.sin(i / 9)))) }); });
        await page.evaluate(() => window.openTab('coins', document.getElementById('nav-coins')));
        await page.waitForSelector('#coBody tr[data-sym]');
        assert.equal(await page.isVisible('#coSecNote'), false); assert.equal(asked.length, 0);
        await page.click('#coTf [data-tf="1s"]');
        await page.waitForFunction(() => /Зараз є 6 хв/.test(document.getElementById('coSecNote').textContent));
        assert.equal(asked.length, 1); assert.match(asked[0], /symbol=BTCUSDT/);
        const bars = () => page.$eval('#coCharts .ch-card', c => +c.dataset.view.split(',')[2]);
        assert.equal(await bars(), 400);
        const url = await page.evaluate(t => { const w = window.__sockets.find(x => /aggTrade/.test(x.url)); w.onmessage({ data: JSON.stringify({ data: { s: 'BTCUSDT', a: 401, T: t, p: '105', q: '1', m: false } }) }); return w.url; }, T0 + 402e3);
        assert.match(url, /market\/stream\?streams=btcusdt@aggTrade$/);
        await page.waitForFunction(() => document.querySelector('#coCharts .ch-card').dataset.view.endsWith(',403'));
        if (process.env.SHOTS) { await page.setViewportSize({ width: 360, height: 800 }); await page.waitForTimeout(400); await page.screenshot({ path: `${process.env.SHOTS}/seconds.png` }); assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)); }
        await page.click('#coTf [data-tf="5s"]');
        await page.waitForFunction(() => { const n = +document.querySelector('#coCharts .ch-card').dataset.view.split(',')[2]; return n > 70 && n < 85; });
        assert.equal(asked.length, 1, 'інший секундний таймфрейм — ті самі угоди');
        await page.evaluate(() => { window.__closed = 0; window.__sockets.filter(x => /aggTrade/.test(x.url)).forEach(w => { w.close = () => { window.__closed++; }; }); window.openTab('charts', document.getElementById('nav-charts')); });
        await page.waitForFunction(() => window.__closed === 1);
    }, browser);

    await run('coins: «Мої угоди» draws the bot trades of this coin only after the button and asks for nothing before', async page => {
        const reqs = [];
        page.on('request', r => { if (r.url().includes('/rest/v1/bot_trades')) reqs.push(decodeURIComponent(r.url())); });
        await tradeSetup(page, {});
        await botRoutes(page, {});
        await liveSetup(page);
        await page.reload();
        await page.waitForFunction(() => window.liveFeed && window.liveFeed.getCandles('BTCUSDT').length > 50);
        await page.evaluate(() => window.openTab('coins'));
        await page.waitForSelector('#coCharts .ch-card');
        const sym = await page.evaluate(() => window.coinsSymbol());
        const last = await page.evaluate(s => { const c = window.liveFeed.getCandles(s).slice(-20); return { t: c[2].time, p: c[2].close, t2: c[15].time, p2: c[15].close, e: c[19].close }; }, sym);
        const iso = t => new Date(t).toISOString(), base = { symbol: sym, side: 'long', sl: last.e * 0.999, tp: last.e * 1.001 };
        await page.route(`**/${SB_HOST}/rest/v1/bot_trades**`, r => r.fulfill({ status: 200, contentType: 'application/json', headers: CORS, body: JSON.stringify([
            { ...base, status: 'closed', entry: last.p, exit: last.p2, pnl: 1.5, opened_at: iso(last.t), closed_at: iso(last.t2) },
            { ...base, status: 'open', entry: last.e, opened_at: iso(last.t2) }]) }));
        await page.click('#coTf [data-tf="1m"]');
        assert.equal(reqs.length, 0);
        await page.evaluate(() => { window.__txt = []; const f = CanvasRenderingContext2D.prototype.fillText; CanvasRenderingContext2D.prototype.fillText = function (t, ...a) { window.__txt.push(String(t)); return f.call(this, t, ...a); }; });
        await page.click('#coDraw [data-act="mine"]');
        await page.waitForFunction(() => window.__txt.includes('+1.50') && window.__txt.some(t => t.startsWith('вхід ')));
        assert.equal(await page.getAttribute('#coDraw [data-act="mine"]', 'aria-pressed'), 'true');
        assert.equal(reqs.length, 1); assert.match(reqs[0], new RegExp(`symbol=eq\\.${sym}`));
        if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/my-trades.png` });
        await page.evaluate(() => { window.__txt = []; }); await page.click('#coDraw [data-act="mine"]');
        await page.waitForTimeout(200);
        assert.ok(!(await page.evaluate(() => window.__txt)).includes('+1.50'));
    }, browser);

    await run('coins: «Мої угоди» without a session explains how to sign in', async page => {
        await liveSetup(page);
        await page.evaluate(() => window.openTab('coins'));
        await page.click('#coDraw [data-act="mine"]');
        await page.waitForFunction(() => /увійдіть і підтвердіть 2FA/.test(document.getElementById('coDraw').textContent));
    }, browser);

    await run('bot stop: wait and close buttons, list before closing, one request, closing state', async page => {
        const row = { enabled: true, settings: { exchange: 'bybit', symbols: ['BTCUSDT'], deposit: 1000, strat: { dca: { p: 'calm', live: true } } }, last_run_at: null, last_note: null };
        const base = { status: 'open', exchange: 'bybit', notional: 50, lev: 3, entry: 100, created_at: new Date().toISOString(), close_req: null };
        const trades = [{ ...base, id: 1, symbol: 'BTCUSDT', side: 'long', strategy: 'dca' }, { ...base, id: 2, symbol: 'APTUSDT', side: 'short', strategy: null }];
        const calls = await tradeSetup(page, { fn: () => ({ status: 200, json: { positions: [{ symbol: 'BTCUSDT', amt: 1, pnl: -1.25 }, { symbol: 'APTUSDT', amt: -1, pnl: 2 }, { symbol: 'XRPUSDT', amt: 5, pnl: 99 }] } }) });
        await botRoutes(page, { row, trades });
        const sent = []; let fail = false;
        await page.route(`**/${SB_HOST}/rest/v1/rpc/bot_stop`, r => {
            if (r.request().method() === 'OPTIONS') return r.fulfill({ status: 200, headers: CORS });
            const b = JSON.parse(r.request().postData()); sent.push(b);
            if (fail) return r.fulfill({ status: 400, contentType: 'application/json', headers: CORS, body: '{"message":"mfa required"}' });
            if (b.p_strategy) row.settings.strat[b.p_strategy].live = false; else row.enabled = false;
            if (b.p_close) for (const t of trades) if (!b.p_strategy || t.strategy === b.p_strategy) t.close_req = new Date().toISOString();
            return r.fulfill({ status: 200, contentType: 'application/json', headers: CORS, body: '1' });
        });
        const shot = async n => { if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/${n}.png` }); };
        await page.evaluate(() => window.openTab('bot', document.getElementById('nav-bot')));
        await page.waitForFunction(() => /0,75/.test(document.getElementById('bsHead').textContent));
        assert.match(await page.textContent('#bsHead'), /2 угоди, зараз \+0,75 USDT/);
        assert.ok(calls.exchange.every(x => x.action === 'positions'));
        await shot('stop-panel');
        // картка стратегії: лише її угода; перше натискання нічого не надсилає
        await page.click('[data-bs="dca"] [data-stop="close"]');
        assert.equal(await page.locator('#bsList li').count(), 1); assert.match(await page.textContent('#bsList'), /BTC.*−1,25/s);
        assert.match(await page.textContent('#bsDlg'), /докупили ту саму монету/);
        assert.equal(sent.length, 0);
        await page.click('#bsNo'); assert.equal(sent.length, 0);
        // відмова сервера видна, стан не змінився
        fail = true; await page.click('#bsBtns [data-stop="wait"]');
        await page.waitForFunction(() => /2FA/.test(document.getElementById('bsMsg').textContent)); fail = false;
        assert.equal(await page.textContent('#boState'), 'Увімкнено');
        // закрити угоди стратегії: подвійне натискання — один запит
        sent.length = 0;
        await page.click('[data-bs="dca"] [data-stop="close"]'); await shot('stop-dialog');
        await page.evaluate(() => { const b = document.getElementById('bsYes'); b.click(); b.click(); });
        await page.waitForFunction(() => /Закривається: BTC/.test(document.getElementById('bsWait').textContent));
        assert.deepEqual(sent, [{ p_close: true, p_strategy: 'dca', p_bot: 1 }]);
        assert.equal(await page.isChecked('.st-card[data-id="dca"] [data-live]'), false);
        assert.equal(await page.isDisabled('[data-bs="dca"] [data-stop="close"]'), true);
        // увесь бот: зупинити й чекати, потім увімкнути знову
        await page.click('#bsBtns [data-stop="wait"]');
        await page.waitForSelector('#bsBtns [data-stop="on"]');
        assert.deepEqual(sent[1], { p_close: false, p_strategy: null, p_bot: 1 });
        assert.equal(await page.textContent('#boState'), 'Вимкнено');
        assert.equal(await page.isEnabled('#bsBtns [data-stop="close"]'), true); await shot('stop-off');
        for (const width of [320, 1024]) {
            await page.setViewportSize({ width, height: 800 });
            await page.evaluate(() => { const v = innerWidth > 400 ? 'light' : 'dark'; if (v === 'light') Object.assign(document.documentElement.dataset, { theme: v, tone: v }); });
            assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), 'ширина ' + width); await shot('stop-' + width);
        }
        await page.locator('.st-card[data-id="dca"]').scrollIntoViewIfNeeded(); await shot('stop-card');
    }, browser);

    await run('bots: switch shows only that bot, copy is off, rename, remove, shared limits; saving goes to the chosen bot; 320 px', async page => {
        const mk = (id, name, enabled, over = {}) => ({ bot_id: id, name, enabled, settings: { exchange: 'bybit', symbols: [id === 1 ? 'BTCUSDT' : 'HYPEUSDT'], deposit: id * 1000, strat: { lvlBreak: { p: id === 1 ? 'calm' : 'agro', live: true, syms: [id === 1 ? 'ETHUSDT' : 'SOLUSDT'] } }, ...over }, last_run_at: null, last_note: null, watch: null });
        let bots = [mk(1, 'Бот 1', true), mk(2, 'Для <b>HYPE</b>', false)], err = null;
        const now = Date.now(), iso = d => new Date(now - d).toISOString(), t = (id, bot_id, status, pnl, symbol) => ({ id, bot_id, status, pnl, symbol, side: 'long', strategy: 'lvlBreak', notional: 100, lev: 3, entry: 100, exit: 101, reason: 'tp', exchange: 'bybit', created_at: iso(9e5), opened_at: iso(9e5), closed_at: status === 'closed' ? iso(1000) : null });
        const trades = [t(1, 1, 'closed', -12.5, 'ETHUSDT'), t(2, 1, 'open', null, 'BTCUSDT'), t(3, 2, 'closed', 4, 'SOLUSDT')], rpc = [];
        await tradeSetup(page); await botRoutes(page);
        const byId = u => { const m = /bot_id=eq\.(\d+)/.exec(decodeURIComponent(u)); return m ? +m[1] : null; };
        const json = (r, b, status = 200) => r.fulfill({ status, contentType: 'application/json', headers: CORS, body: JSON.stringify(b) });
        await page.route(`**/${SB_HOST}/rest/v1/bot_settings**`, r => { const id = byId(r.request().url()); return json(r, bots.filter(b => !id || b.bot_id === id)); });
        await page.route(`**/${SB_HOST}/rest/v1/bot_trades**`, r => { const id = byId(r.request().url()); return json(r, trades.filter(x => !id || x.bot_id === id)); });
        await page.route(`**/${SB_HOST}/rest/v1/rpc/bot_*`, r => {
            if (r.request().method() === 'OPTIONS') return r.fulfill({ status: 200, headers: CORS });
            const fn = r.request().url().split('/').pop(), b = JSON.parse(r.request().postData()); rpc.push([fn, b]);
            if (err) return json(r, { message: err }, 400);
            if (fn === 'bot_copy') { bots = [...bots, { ...bots.find(x => x.bot_id === b.p_bot), bot_id: 3, name: b.p_name, enabled: false }]; return json(r, 3); }
            if (fn === 'bot_rename') bots = bots.map(x => (x.bot_id === b.p_bot ? { ...x, name: b.p_name } : x));
            if (fn === 'bot_remove') bots = bots.filter(x => x.bot_id !== b.p_bot);
            if (fn === 'bot_save') bots = bots.map(x => (x.bot_id === b.p_bot ? { ...x, enabled: b.p_enabled, settings: b.p_settings } : x));
            return json(r, null);
        });
        const shot = async n => { if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/${n}.png` }); };
        await page.evaluate(() => window.openTab('bot', document.getElementById('nav-bot')));
        await page.waitForFunction(() => /Відкрито 1 з 3/.test(document.getElementById('blAll').textContent));
        assert.match(await page.textContent('#blAll'), /сьогодні −8,50 USDT, стоп після −30,00/);
        assert.equal(await page.locator('#blTabs b b').count(), 0); assert.match(await page.textContent('#blTabs'), /Для <b>HYPE<\/b>/);
        assert.equal(await page.inputValue('#boSyms'), 'BTC'); await page.waitForFunction(() => /ETH/.test(document.getElementById('brList').textContent));
        assert.ok(!/SOL/.test(await page.textContent('#brList'))); await shot('bots');
        assert.equal(await page.isDisabled('#blDrop'), true); assert.match(await page.textContent('#blHint'), /Спершу зупиніть бота/);
        // незбережене: питаємо; відмова лишає бота, згода перемикає
        await page.fill('#boSyms', 'XRP');
        page.once('dialog', d => d.dismiss()); await page.click('#blTabs [data-bot="2"]'); await page.waitForTimeout(150);
        assert.equal(await page.getAttribute('#blTabs [data-bot="1"]', 'aria-checked'), 'true'); assert.equal(await page.inputValue('#boSyms'), 'XRP');
        page.once('dialog', d => d.accept());
        const gone = await page.evaluate(() => { document.querySelector('#blTabs [data-bot="2"]').click(); return document.getElementById('bsRoot').hidden; });
        assert.equal(gone, true, 'кнопки попереднього бота зникають одразу');
        await page.waitForFunction(() => document.getElementById('boSyms').value === 'HYPE' && /SOL/.test(document.getElementById('brList').textContent));
        assert.ok(!/ETH/.test(await page.textContent('#brList'))); assert.equal(await page.textContent('#boState'), 'Вимкнено'); await page.waitForFunction(() => /Відкритих угод немає/.test(document.getElementById('bsHead').textContent) && !document.getElementById('bsRoot').hidden);
        assert.match(await page.textContent('.st-card[data-id="lvlBreak"]'), /SOL/);
        // збереження — вибраному боту
        await page.fill('#bo_deposit', '1500'); await page.click('#boSave'); await page.waitForFunction(() => /Збережено/.test(document.getElementById('boMsg').textContent));
        assert.equal(rpc.at(-1)[1].p_bot, 2); assert.equal(bots[0].settings.deposit, 1000);
        // копія: назву підказано, нічого не вмикається, показано копію
        await page.click('#blCopy'); assert.equal(await page.inputValue('#blIn'), 'Бот 2'); await shot('bots-copy');
        await page.fill('#blIn', ' Третій '); await page.evaluate(() => { const b = document.getElementById('blYes'); b.click(); b.click(); });
        await page.waitForFunction(() => document.querySelector('#blTabs [data-bot="3"]')?.getAttribute('aria-checked') === 'true');
        assert.deepEqual(rpc.filter(x => x[0] === 'bot_copy'), [['bot_copy', { p_bot: 2, p_name: 'Третій' }]]);
        await page.waitForFunction(() => document.getElementById('boState').textContent === 'Вимкнено'); assert.equal(await page.isDisabled('#blCopy'), true);
        assert.match(await page.textContent('#blMsg'), /Бот вимкнений/);
        await page.click('#blName'); await page.fill('#blIn', 'Тест'); await page.click('#blYes'); await page.waitForFunction(() => /Тест/.test(document.getElementById('blTabs').textContent));
        // прибрати: відмова сервера видна, потім прибрано й показано іншого
        err = 'bot has trades'; await page.click('#blDrop'); await page.click('#blYes'); await page.waitForFunction(() => /ще є відкриті угоди/.test(document.getElementById('blMsg').textContent));
        assert.equal(bots.length, 3); err = null; await page.click('#blDrop'); await page.click('#blYes');
        await page.waitForFunction(() => document.querySelectorAll('#blTabs [data-bot]').length === 2 && document.getElementById('boSyms').value === 'BTC');
        // спільні ліміти
        await page.click('#blEdit'); await page.fill('#blMax', '1'); await page.fill('#blLoss', '0.5'); await shot('bots-limits'); await page.click('#blSave');
        await page.waitForFunction(() => /Відкрито 1 з 1/.test(document.getElementById('blAll').textContent));
        assert.deepEqual(rpc.at(-1), ['bot_limits', { p_max_open: 1, p_loss_pct: 0.5 }]); assert.match(await page.textContent('#blStop'), /ліміт збитку досягнуто/);
        for (const width of [320, 1024]) {
            await page.setViewportSize({ width, height: 800 });
            if (width > 400) await page.evaluate(() => Object.assign(document.documentElement.dataset, { theme: 'light', tone: 'light' }));
            await page.evaluate(() => document.getElementById('blRoot').scrollIntoView());
            assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), 'ширина ' + width); await shot('bots-' + width);
        }
    }, browser);

    await run('bot tab: highlighted button in the top menu and in the phone bottom menu', async page => {
        await tradeSetup(page, { session: null });
        // телефон: «Бот» у «Меню» (у нижньому меню його місце зайняли Плотності)
        await goTab(page, 'bot');
        assert.equal(await page.isVisible('#view-bot'), true);
        assert.equal(await page.getAttribute('#moreSheet [data-tab="bot"]', 'aria-current'), 'page');
        assert.equal(await page.$eval('#mNav [data-more]', b => b.classList.contains('is-on')), true);
        await page.click('#mNav [data-tab="dens"]');
        assert.equal(await page.isVisible('#view-dens'), true);
        // компʼютер: окрема кнопка «Бот» поруч зі «Скринером»
        await page.setViewportSize({ width: 1280, height: 800 }); await page.waitForTimeout(200);
        assert.equal(await page.isVisible('#nav-bot'), true);
        await page.click('#nav-bot');
        assert.equal(await page.isVisible('#view-bot'), true);
        assert.equal(await page.$eval('#nav-bot', b => b.classList.contains('gold-btn')), true);
    }, browser);

    await run('bot tab: without a session it only points to sign-in', async page => {
        await tradeSetup(page, { session: null });
        await page.evaluate(() => window.openTab('bot', document.getElementById('nav-bot')));
        await page.waitForTimeout(300);
        assert.equal(await page.isVisible('#boMain'), false);
        assert.match(await page.textContent('#boGate'), /Увійдіть в акаунт Scope/);
        await page.click('#boGo');
        assert.equal(await page.$eval('#view-trade', e => e.classList.contains('hidden')), false);
    }, browser);

    await run('bot tab: without a session the «Злам структури» constructor is visible, the button scrolls to it, saving explains sign-in and sends nothing', async page => {
        await tradeSetup(page, { session: null });
        const saved = await botRoutes(page);
        const dialogs = [];
        page.on('dialog', d => { dialogs.push(d.message()); d.accept(); });
        await page.setViewportSize({ width: 360, height: 800 });
        await page.evaluate(() => window.openTab('bot', document.getElementById('nav-bot')));
        await page.waitForTimeout(300);
        assert.equal(await page.isVisible('#boMain'), false);
        // конструктор не схований разом із налаштуваннями бота
        assert.equal(await page.isVisible('#bcForm'), true);
        assert.equal(await page.locator('#bcForm .bc-sec').count(), 5);
        await page.click('#stGrid [data-fam="bos"] [data-bos]');
        await page.waitForFunction(() => { const r = document.getElementById('bcTitle').getBoundingClientRect(); return r.height > 0 && r.top >= -2 && r.top < innerHeight / 2; }, null, { timeout: 3000 });
        // «Торгувати на Bybit Demo» у каталозі: зрозуміла підказка замість «permission denied», запиту немає
        await page.click('#stGrid [data-id="impFade"] [data-live]');        // не check(): без збереження позначка вертається, і check() чекав би вічно
        await page.waitForFunction(() => /спершу увійдіть в акаунт Scope/.test(document.querySelector('#stGrid [data-id="impFade"] p.st-note[role="status"]')?.textContent || ''));
        assert.equal(await page.isChecked('#stGrid [data-id="impFade"] [data-live]'), false);
        // збереження конструктора — та сама підказка
        await page.click('#bcSave');
        await page.waitForFunction(() => /Не збережено: спершу увійдіть в акаунт Scope/.test(document.getElementById('bcMsg').textContent));
        assert.equal(saved.length, 0);
    }, browser);

    await run('bot tab: signed in without 2FA — saving a strategy asks for 2FA and sends nothing', async page => {
        await tradeSetup(page, { session: fakeSession('aal1', VERIFIED) });
        const saved = await botRoutes(page);
        page.on('dialog', d => d.accept());
        await page.evaluate(() => window.openTab('bot', document.getElementById('nav-bot')));
        await page.waitForTimeout(300);
        assert.match(await page.textContent('#boGate'), /Підтвердіть 2FA/);
        await page.click('#stGrid [data-id="impFade"] [data-live]');        // не check(): без збереження позначка вертається, і check() чекав би вічно
        await page.waitForFunction(() => /підтвердіть 2FA/.test(document.querySelector('#stGrid [data-id="impFade"] p.st-note[role="status"]')?.textContent || ''));
        assert.equal(saved.length, 0);
    }, browser);

    await run('bot tab: server refuses bot_save as unauthenticated — plain sign-in hint instead of «permission denied»', async page => {
        await tradeSetup(page);
        await botRoutes(page, { row: { enabled: true, settings: { exchange: 'bybit', symbols: ['ETHUSDT'], deposit: 1000 }, last_run_at: null, last_note: null } });
        await page.route(`**/${SB_HOST}/rest/v1/rpc/bot_save`, r => {
            if (r.request().method() === 'OPTIONS') return r.fulfill({ status: 200, headers: CORS });
            return r.fulfill({ status: 401, contentType: 'application/json', headers: CORS, body: JSON.stringify({ code: '42501', details: null, hint: null, message: 'permission denied for function bot_save' }) });
        });
        page.on('dialog', d => d.accept());
        await page.evaluate(() => window.openTab('bot', document.getElementById('nav-bot')));
        await page.waitForFunction(() => !document.getElementById('boMain').hidden && document.querySelector('#stGrid [data-id="impFade"] [data-live]'));
        await page.click('#stGrid [data-id="impFade"] [data-live]');        // не check(): без збереження позначка вертається, і check() чекав би вічно
        await page.waitForFunction(() => /Не збережено/.test(document.querySelector('#stGrid [data-id="impFade"] p.st-note[role="status"]')?.textContent || ''));
        const note = await page.textContent('#stGrid [data-id="impFade"] p.st-note[role="status"]');
        assert.match(note, /спершу увійдіть в акаунт Scope/);
        assert.doesNotMatch(note, /permission denied/);
    }, browser);

    await run('bot tab: strategy catalogue — 10 cards with profiles, history check on Bybit candles for all three profiles', async page => {
        await tradeSetup(page, { session: null });
        const now = Math.floor(Date.now() / 60000) * 60000;
        const ok = body => ({ status: 200, contentType: 'application/json', headers: { 'access-control-allow-origin': '*' }, body: JSON.stringify({ retCode: 0, retMsg: 'OK', result: body }) });
        const asked = [];
        await page.route('**/api.bybit.com/**', route => {
            const u = new URL(route.request().url());
            asked.push(u.searchParams.get('symbol'));
            if (u.searchParams.get('symbol') === 'BADUSDT') return route.fulfill({ status: 500, body: '' });
            const end = +(u.searchParams.get('end') || now), n = +u.searchParams.get('limit');
            const list = Array.from({ length: n }, (_, i) => { const t = end - (end % 60000) - i * 60000, k = t / 60000, c = 100 + 3 * Math.sin(k / 40) + (k % 97 === 0 ? 2 : 0);
                return [String(t), String(c), String(c + 0.3), String(c - 0.3), String(c), '10', String(k % 97 === 0 ? 9000 : 1000)]; });
            return route.fulfill(ok({ list }));
        });
        await page.evaluate(() => window.openTab('bot', document.getElementById('nav-bot')));
        await page.waitForTimeout(300);
        assert.equal(await page.locator('#stGrid .st-card').count(), 10);
        assert.match(await page.textContent('#stGrid [data-id="denBounce"]'), /Перевірка й торгівля.*Перевірити на історії стакана/s);
        assert.equal(await page.locator('#stGrid [data-id="denBounce"] [data-test]').count(), 0);
        assert.equal(await page.locator('#stGrid [data-test]').count(), 7);
        // профіль: вибір видно одразу й пам'ятається після перезавантаження
        await page.click('#stGrid [data-id="lvlBreak"] [data-prof="agro"]');
        assert.equal(await page.getAttribute('#stGrid [data-id="lvlBreak"] [data-prof="agro"]', 'aria-checked'), 'true');
        assert.match(await page.textContent('#stGrid [data-id="lvlBreak"] .st-facts'), /пробій ≥ 0,2 NATR/);
        await page.reload(); await page.evaluate(() => window.openTab('bot', document.getElementById('nav-bot'))); await page.waitForTimeout(300);
        assert.equal(await page.getAttribute('#stGrid [data-id="lvlBreak"] [data-prof="agro"]', 'aria-checked'), 'true');
        // перевірка на історії: 5 сторінок свічок, три профілі
        await page.click('#stGrid [data-id="lvlBreak"] [data-test]');
        await page.waitForSelector('#stGrid [data-id="lvlBreak"] .st-res', { timeout: 8000 });
        assert.equal(await page.locator('#stGrid [data-id="lvlBreak"] .st-col').count(), 3);
        assert.equal(await page.locator('#stGrid [data-id="lvlBreak"] .st-col.on').count(), 1);
        assert.match(await page.textContent('#stGrid [data-id="lvlBreak"] .st-res'), /BTC, 3,5 доби хвилинних свічок Bybit/);
        assert.equal(asked.filter(x => x === 'BTCUSDT').length, 5);
        // друга стратегія на тій самій монеті — без нового завантаження
        await page.click('#stGrid [data-id="dca"] [data-test]');
        await page.waitForSelector('#stGrid [data-id="dca"] .st-res', { timeout: 8000 });
        assert.equal(asked.filter(x => x === 'BTCUSDT').length, 5);
        // помилка біржі — зрозумілий текст
        await page.fill('#stSym', 'bad');
        await page.click('#stGrid [data-id="impFade"] [data-test]');
        await page.waitForSelector('#stGrid [data-id="impFade"] .st-err', { timeout: 8000 });
        assert.match(await page.textContent('#stGrid [data-id="impFade"] .st-err'), /Не вдалося перевірити: Bybit відповів 500/);
        // без горизонтального прокручування на телефоні
        assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), true);
        await page.click('#stGrid [data-fam="bos"] [data-bos]');
    }, browser);

    await run('bot tab: history report — windows, fresh period and a coin table; a failed coin is named, a run can be stopped', async page => {
        await tradeSetup(page, { session: null });
        const asked = [];
        let hold = false;
        await page.route('**/api.bybit.com/v5/market/kline**', async route => {
            const q = new URL(route.request().url()).searchParams, s = q.get('symbol');
            asked.push(s);
            if (hold) await new Promise(r => setTimeout(r, 400));
            if (s === 'BADUSDT') return route.fulfill({ status: 500, body: '' }).catch(() => {});
            const list = [];
            for (let t = +q.get('end') + 1 - 60000; t >= +q.get('start'); t -= 60000) { const k = t / 60000, c = 100 + 3 * Math.sin(k / 40) + (k % 97 === 0 ? 2 : 0);
                list.push([String(t), String(c), String(c + 0.3), String(c - 0.3), String(c), '10', String(k % 97 === 0 ? 9000 : 1000)]); }
            return route.fulfill({ status: 200, contentType: 'application/json', headers: { 'access-control-allow-origin': '*' }, body: JSON.stringify({ retCode: 0, result: { list } }) }).catch(() => {});
        });
        await page.evaluate(() => window.openTab('bot', document.getElementById('nav-bot')));
        await page.waitForTimeout(300);
        assert.equal(await page.locator('#srPick option').count(), 10);
        await page.click('#stGrid [data-id="dca"] [data-report]');
        assert.equal(await page.inputValue('#srPick'), 'dca');
        assert.equal(await page.inputValue('#srSyms'), 'BTC, ETH, SOL');
        await page.selectOption('#srDays', '7'); await page.fill('#srSyms', 'btc, bad'); await page.click('#srGo');
        await page.waitForSelector('#srOut .sr-res', { timeout: 15000 });
        assert.match(await page.textContent('#srMsg'), /Не враховано: BAD \(Bybit відповів 500\)/);
        assert.equal(asked.filter(x => x === 'BTCUSDT').length, 12);        // 8 діб по 1000 хвилин
        assert.equal(await page.locator('#srOut tbody tr').count(), 1);
        assert.equal(await page.locator('#srOut .sr-bars li').count(), 7);
        assert.match(await page.textContent('#srOut .sr-count'), /\d+ з \d+ вікон у плюсі/);
        await page.selectOption('#srDays', '30'); await page.fill('#srSyms', 'btc'); await page.click('#srGo');
        await page.waitForSelector('#srOut [data-unit="week"]', { timeout: 15000 });
        await page.click('#srOut [data-unit="week"]');
        assert.equal(await page.locator('#srOut .sr-bars li').count(), 4);
        assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), true);
        hold = true; await page.click('#srGo'); await page.click('#srStop');
        await page.waitForFunction(() => document.getElementById('srMsg').textContent === 'Зупинено.');
        assert.equal(await page.isEnabled('#srGo'), true); assert.equal(await page.locator('#srOut .sr-res').count(), 0);
        if (process.env.SHOT) { hold = false; await page.selectOption('#srDays', '30'); await page.fill('#srSyms', 'btc, eth'); await page.click('#srGo'); await page.waitForSelector('#srOut .sr-res'); await page.locator('.sr').screenshot({ path: process.env.SHOT + '/sr-m.png' }); }
    }, browser);

    // Свічки 1 хв для звітів: щодві години — різкий рух із обсягом і відкат
    const minuteBars = async (route, asked) => {
        const u = new URL(route.request().url()), q = u.searchParams, bn = /fapi/.test(u.host), list = [];
        if (asked) asked.push(u.host + '|' + q.get('symbol'));
        const from = +(q.get('start') || q.get('startTime')), to = +(q.get('end') || q.get('endTime'));
        for (let t = to + 1 - 60000; t >= from; t -= 60000) { const k = t / 60000, x = k % 120, c = 100 + 0.2 * Math.sin(k / 7) + (x < 4 ? x * 0.8 : x < 20 ? 3.2 - (x - 4) * 0.2 : 0), v = x < 5 ? 9000 : 1000;
            const row = [t, String(c), String(c + 0.15), String(c - 0.15), String(c + 0.02), '10', String(v)]; list.push(bn ? [...row.slice(0, 6), t + 59999, String(v)] : row.map(String)); }
        return route.fulfill({ status: 200, contentType: 'application/json', headers: { 'access-control-allow-origin': '*' }, body: JSON.stringify(bn ? list.reverse() : { retCode: 0, result: { list } }) }).catch(() => {});
    };

    await run('bot tab: density strategies are tested on the recorded order book, a rating of all strategies, tick check on Binance', async page => {
        await tradeSetup(page, { session: null, url: `http://localhost:${port}/` });
        const now = Math.floor(Date.now() / 60000), since = now - 600, asked = [], ticks = [];
        await page.route('**/api.bybit.com/v5/market/kline**', r => minuteBars(r, asked));
        await page.route('**/fapi.binance.com/fapi/v1/klines**', r => minuteBars(r, asked));
        await page.route('**/fapi.binance.com/fapi/v1/aggTrades**', r => { const q = new URL(r.request().url()).searchParams; ticks.push(q.get('startTime')); return r.fulfill({ status: 200, contentType: 'application/json', headers: { 'access-control-allow-origin': '*' }, body: '[]' }); });
        await page.route('**/rest/v1/book_history**', r => {
            const q = new URL(r.request().url()).searchParams, send = b => r.fulfill({ status: 200, contentType: 'application/json', headers: { 'access-control-allow-origin': '*' }, body: JSON.stringify(b) });
            if (q.get('select') === 't') return send([{ t: since }]);
            const [a, b] = q.getAll('t').map(x => +x.split('.')[1]), list = [];
            for (let t = Math.max(a, since); t < Math.min(b, now); t++) list.push({ t, x: { p: 100, f: [95, 105], w: t % 60 < 10 ? [[99.8, 5000, 50]] : [], g: t % 60 === 10 ? [[99.8, 0]] : [], s: [1, 1, 1, 1, 1, 1, 1, 1, 1, 1] } });
            return send(list);
        });
        await page.evaluate(() => window.openTab('bot', document.getElementById('nav-bot')));
        await page.waitForTimeout(300);
        await page.click('#stGrid [data-id="denBounce"] [data-report]');
        assert.equal(await page.inputValue('#srPick'), 'denBounce'); assert.equal(await page.isVisible('#srModeWrap'), false);
        await page.selectOption('#srDays', '7'); await page.fill('#srSyms', 'btc'); await page.click('#srGo');
        await page.waitForSelector('#srOut .sr-res', { timeout: 15000 });
        assert.match(await page.textContent('#srOut'), /Стакан записується з .*є 100 % хвилин/);
        assert.match(await page.textContent('#srOut'), /Відскок від плотності/);
        assert.equal(await page.locator('#srOut tbody tr').count(), 1);
        await page.fill('#srSyms', 'near'); await page.click('#srGo');
        await page.waitForFunction(() => /NEAR \(історію стакана цієї монети Scope не збирає\)/.test(document.getElementById('srMsg').textContent));

        await page.selectOption('#srPick', 'all'); await page.fill('#srSyms', 'btc'); await page.click('#srGo');
        await page.waitForSelector('#srOut [data-take]', { timeout: 30000 });
        assert.equal(await page.locator('#srOut tbody tr').count(), 21, '7 стратегій × 3 профілі');
        assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), true);
        await shotOf(page, '#srOut', 'rank');
        const take = await page.$eval('#srOut [data-take]', b => b.dataset.take.split('|'));
        await page.click('#srOut [data-take]');
        await page.waitForFunction(() => /збережено/.test(document.getElementById('srMsg').textContent));
        assert.equal(await page.getAttribute(`#stGrid [data-id="${take[0]}"] [data-prof="${take[1]}"]`, 'aria-checked'), 'true');

        await page.selectOption('#srPick', 'impFade'); await page.fill('#srSyms', 'btc'); await page.selectOption('#srMode', 'ticks'); asked.length = 0; await page.click('#srGo');
        await page.waitForSelector('#srOut .sr-res', { timeout: 60000 });
        assert.ok(asked.every(x => /^fapi/.test(x)), 'свічки й тики — з однієї біржі');
        assert.match(await page.textContent('#srOut'), /Перевірка по тиках, останні \d+ угод/); assert.ok(ticks.length > 0);
    }, browser);

    await run('AI review: asks for the key once, sends only market numbers, shows the answer as plain text', async page => {
        await tradeSetup(page);
        const json = (r, b, s = 200) => r.fulfill({ status: s, contentType: 'application/json', headers: CORS, body: JSON.stringify(b) });
        let key = [], fail = null; const sent = [], rpc = [];
        await page.route('**/fapi/v1/klines**', r => json(r, Array.from({ length: 100 }, (_, i) => [1767000000000 + i * 9e5, '100', '102', '99', '101', '5', 0, '500'])));
        await page.route(`**/${SB_HOST}/rest/v1/ai_keys**`, r => json(r, key));
        await page.route(`**/${SB_HOST}/rest/v1/rpc/ai_key_save`, r => { if (r.request().method() === 'OPTIONS') return r.fulfill({ status: 200, headers: CORS }); rpc.push(JSON.parse(r.request().postData())); key = [{ key_hint: 'zz99' }]; return json(r, null); });
        await page.route(`**/${SB_HOST}/functions/v1/ai`, r => { if (r.request().method() === 'OPTIONS') return r.fulfill({ status: 200, headers: CORS }); sent.push(JSON.parse(r.request().postData()));
            return fail ? json(r, { error: fail }, 429) : json(r, { ok: true, verdict: 'wait', summary: 'Ціна стоїть <img src=x onerror=window.__x=1>.', trend: 'Без напрямку.', levels: ['102 — верх'], risks: ['Мало руху'] }); });
        await page.evaluate(() => window.openTab('coins', document.getElementById('nav-coins')));
        await page.click('#coDraw [data-act="ai"]');
        await page.waitForSelector('#aiKey', { state: 'visible' }); assert.equal(await page.isDisabled('#aiGo'), true);
        await page.fill('#aiKey', 'AIzaFakeKeyForTests_000zz99'); await page.click('#aiKeySave');
        await page.waitForFunction(() => /zz99/.test(document.getElementById('aiKeyHint').textContent) && !document.getElementById('aiGo').disabled);
        assert.equal(await page.inputValue('#aiKey'), ''); assert.deepEqual(rpc, [{ p_key: 'AIzaFakeKeyForTests_000zz99' }]);
        await page.click('#aiGo'); await page.waitForSelector('#aiOut .ai-v');
        assert.match(await page.textContent('#aiOut'), /неясно, краще чекати.*Ціна стоїть <img.*102 — верх.*Мало руху/s); assert.equal(await page.evaluate(() => window.__x), undefined);
        assert.deepEqual(Object.keys(sent[0]).sort(), ['candles', 'lang', 'symbol', 'tf']); assert.equal(sent[0].candles.length, 100); assert.equal(sent[0].candles[0].length, 6);
        await shotOf(page, '#aiDlg', 'ai');
        fail = 'quota'; await page.click('#aiGo');
        await page.waitForFunction(() => /ліміт Gemini вичерпано/.test(document.getElementById('aiMsg').textContent));
    }, browser);

    await run('language: Ukrainian by default and without the dictionary; English is chosen in the profile menu and leaves no Ukrainian text', async page => {
        const asked = []; page.on('request', r => { if (r.url().includes('en.json')) asked.push(r.url()); });
        await tradeSetup(page, { url: `http://localhost:${port}/` });
        await botRoutes(page, { row: { enabled: true, settings: { exchange: 'bybit', symbols: ['ETHUSDT'], deposit: 2000, riskPct: 1 }, last_run_at: null, last_note: null },
            trades: [{ symbol: 'ETHUSDT', side: 'long', status: 'closed', notional: 400, lev: 3, entry: 100, sl: 99, tp: 102, exit: 102, pnl: 8, reason: 'tp', created_at: new Date().toISOString(), closed_at: new Date().toISOString() }] });
        assert.match(await page.textContent('#nav-coins'), /Монети/); assert.equal(asked.length, 0); assert.equal(await page.getAttribute('html', 'lang'), 'uk');
        await page.click('#pfBtn'); await Promise.all([page.waitForNavigation(), page.click('#pfLang [data-lang="en"]')]);
        await page.waitForFunction(() => /Coins/.test(document.getElementById('nav-coins').textContent) && !document.documentElement.classList.contains('i18n-wait'));
        const left = new Set(), tabs = await page.$$eval('.tab-view', l => l.map(e => e.id.replace('view-', '')));
        for (const t of tabs) {
            await page.evaluate(id => window.openTab(id, document.getElementById('nav-' + id)), t); await page.waitForTimeout(250);
            for (const x of await page.evaluate(id => {
                const out = [], w = document.createTreeWalker(document.getElementById('view-' + id), NodeFilter.SHOW_TEXT);
                while (w.nextNode()) if (/[а-яіїєґ]/i.test(w.currentNode.data) && !['SCRIPT', 'STYLE', 'TEXTAREA'].includes(w.currentNode.parentNode.nodeName)) out.push(id + ': ' + w.currentNode.data.trim());
                return out;
            }, t)) left.add(x);
            if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/en-${t}.png` });
        }
        if (process.env.I18N_LEFT) require('fs').writeFileSync(process.env.I18N_LEFT, JSON.stringify([...left], null, 1));
        assert.deepEqual([...left].filter(x => !/Бот 1/.test(x)), []);
        await page.click('#pfBtn'); await Promise.all([page.waitForNavigation(), page.click('#pfLang [data-lang="uk"]')]);
        assert.match(await page.textContent('#nav-coins'), /Монети/);
    }, browser);

    await run('bot tab: copy to a second account is off by default, the key goes only to the server, enabling asks first', async page => {
        await tradeSetup(page);
        await botRoutes(page, { row: { enabled: true, settings: { exchange: 'bybit', symbols: ['ETHUSDT'], deposit: 2000, riskPct: 1 }, last_run_at: null, last_note: null } });
        let acc = [], err = null; const rpc = [];
        const json = (r, b, s = 200) => r.fulfill({ status: s, contentType: 'application/json', headers: CORS, body: JSON.stringify(b) });
        await page.route(`**/${SB_HOST}/rest/v1/mirror_accounts**`, r => json(r, acc));
        await page.route(`**/${SB_HOST}/rest/v1/mirror_trades**`, r => json(r, acc.length ? [{ id: 1, symbol: 'ETHUSDT', side: 'long', status: 'closed', pnl: 1.25, note: 'Бот закрив угоду — копію закрито.', created_at: '2026-12-30T10:00:00Z' }] : []));
        await page.route(`**/${SB_HOST}/rest/v1/rpc/mirror_**`, r => {
            if (r.request().method() === 'OPTIONS') return r.fulfill({ status: 200, headers: CORS });
            const fn = r.request().url().split('/').pop(), b = JSON.parse(r.request().postData() || '{}'); rpc.push([fn, b]);
            if (err) return json(r, { message: err }, 400);
            if (fn === 'mirror_save_key') acc = [{ key_hint: 'z999', status: 'ok', enabled: false, share: 1, note: 'Ключ перевірено.' }];
            if (fn === 'mirror_set') acc = [{ ...acc[0], enabled: b.p_enabled, share: b.p_share }];
            if (fn === 'mirror_delete') acc = [];
            return json(r, null);
        });
        await page.evaluate(() => window.openTab('bot', document.getElementById('nav-bot')));
        await page.waitForFunction(() => document.getElementById('mrState').textContent === 'Немає ключа');
        assert.equal(await page.isVisible('#mrCtl'), false); assert.equal(rpc.length, 0);
        await page.fill('#mrKey', 'abcdefghij999'); await page.fill('#mrSecret', 'secretsecretz999'); await page.click('#mrSaveKey');
        await page.waitForFunction(() => /Ключ …z999\. Ключ перевірено/.test(document.getElementById('mrNote').textContent));
        assert.equal(await page.inputValue('#mrSecret'), ''); assert.equal(await page.textContent('#mrState'), 'Вимкнено');
        assert.ok(!(await page.evaluate(() => JSON.stringify(localStorage))).includes('secretsecret'));
        let yes = false; page.on('dialog', d => (yes ? d.accept() : d.dismiss()));
        await page.fill('#mrShare', '0,5'); await page.click('#mrToggle');
        assert.equal(rpc.length, 1, 'без підтвердження не вмикається');
        yes = true; await page.click('#mrToggle');
        await page.waitForFunction(() => document.getElementById('mrState').textContent === 'Копіює');
        assert.deepEqual(rpc[1], ['mirror_set', { p_enabled: true, p_share: 0.5 }]);
        assert.match(await page.textContent('#mrList'), /ETH LONG.*закрита.*\+1,25 USDT/s); await shotOf(page, '#mrRoot', 'mirror');
        err = 'mirror has trades'; await page.click('#mrDel');
        await page.waitForFunction(() => /спершу дочекайтесь/.test(document.getElementById('mrMsg').textContent));
        assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), true);
    }, browser);

    await run('bot tab: shows settings and journal, enabling asks for confirmation and saves once via bot_save', async page => {
        const calls = await tradeSetup(page);
        const saved = await botRoutes(page, {
            row: { enabled: false, settings: { exchange: 'bybit', symbols: ['ETHUSDT'], deposit: 2000, riskPct: 1 }, last_run_at: null, last_note: null },
            trades: [{ symbol: 'ETHUSDT', side: 'long', status: 'closed', notional: 400, lev: 3, entry: 100, sl: 99, tp: 102, exit: 102, pnl: 8, reason: 'tp', created_at: '2026-12-16T10:00:00Z', closed_at: '2026-12-16T11:00:00Z' }]
        });
        await page.evaluate(() => window.openTab('bot', document.getElementById('nav-bot')));
        await page.waitForFunction(() => !document.getElementById('boMain').hidden);
        assert.equal(await page.inputValue('#boSyms'), 'ETH');
        assert.equal(await page.inputValue('#bo_deposit'), '2000');
        assert.match(await page.textContent('#boRisk'), /20\.00 USDT/);
        await page.click('#brDays [data-days="0"]');
        assert.match(await page.textContent('#brList'), /виконано тейк/);
        assert.equal(await page.textContent('#boState'), 'Вимкнено');
        // відмова в підтвердженні: нічого не збережено
        page.once('dialog', d => d.dismiss());
        await page.check('#boOn'); await page.click('#boSave'); await page.waitForTimeout(200);
        assert.equal(saved.length, 0); assert.equal(await page.isChecked('#boOn'), false);
        // згода: один виклик bot_save з увімкненням і парами
        const dialogs = []; page.once('dialog', d => { dialogs.push(d.message()); d.accept(); });
        await page.fill('#boSyms', 'eth, sol'); await page.check('#boOn'); await page.click('#boSave');
        await page.waitForFunction(() => /Бот увімкнено/.test(document.getElementById('boMsg').textContent));
        assert.match(dialogs[0], /Bybit Demo/);
        assert.equal(saved.length, 1);
        assert.equal(saved[0].p_enabled, true);
        assert.deepEqual(saved[0].p_settings.symbols, ['ETHUSDT', 'SOLUSDT']);
        assert.equal(await page.textContent('#boState'), 'Увімкнено');
        assert.equal(calls.exchange.length, 0);                                           // бот із браузера на біржу нічого не надсилає
    }, browser);

    await run('bot tab: guards (0 = off) are shown from saved settings and saved with bot_save; no horizontal scroll at 360 px', async page => {
        await page.setViewportSize({ width: 360, height: 780 });
        await tradeSetup(page);
        const saved = await botRoutes(page, {
            row: { enabled: false, settings: { exchange: 'bybit', symbols: ['ETHUSDT'], deposit: 1000, coinDayMax: 2, btcMovePct: 1.5 }, last_run_at: null, last_note: null }
        });
        await page.evaluate(() => window.openTab('bot', document.getElementById('nav-bot')));
        await page.waitForFunction(() => !document.getElementById('boMain').hidden);
        assert.equal(await page.isVisible('#bo_coinDayMax'), false, 'запобіжники згорнуті');
        await page.click('.bo-guards > summary');
        assert.equal(await page.inputValue('#bo_coinDayMax'), '2');
        assert.equal(await page.inputValue('#bo_btcMovePct'), '1.5');
        assert.equal(await page.inputValue('#bo_stopsN'), '0');
        assert.equal(await page.inputValue('#bo_stopsWinMin'), '60');
        assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), true);
        await page.fill('#bo_stopsN', '3'); await page.fill('#bo_marginCap', '300');
        await page.click('#boSave');
        await page.waitForFunction(() => /збережено/i.test(document.getElementById('boMsg').textContent));
        assert.equal(saved.length, 1);
        const p = saved[0].p_settings;
        assert.equal(p.stopsN, 3); assert.equal(p.marginCap, 300); assert.equal(p.coinDayMax, 2); assert.equal(p.btcMovePct, 1.5);
    }, browser);

    await run('bot tab: drawdown pause is shown with «Відновити» (bot_resume once), events log lists entries', async page => {
        await tradeSetup(page);
        const saved = await botRoutes(page, {
            row: { enabled: true, settings: { exchange: 'bybit', symbols: ['ETHUSDT'], deposit: 1000, ddPausePct: 8 }, last_run_at: null, last_note: null,
                paused_at: '2026-12-19T08:00:00Z', pause_note: 'Просадка 85.00 USDT (≥ 8% від 1000 USDT): бот на паузі.' },
            events: [
                { kind: 'pause', symbol: null, text: 'Просадка 85.00 USDT (≥ 8% від 1000 USDT): бот на паузі.', created_at: '2026-12-19T08:00:00Z' },
                { kind: 'trade', symbol: 'ETHUSDT', text: 'ETHUSDT: закрито (стоп)', created_at: '2026-12-19T07:58:00Z' },
                { kind: 'error', symbol: null, text: 'Помилка запуску: <b>x</b>', created_at: '2026-12-19T07:50:00Z' }
            ]
        });
        await page.setViewportSize({ width: 360, height: 800 });
        await page.evaluate(() => window.openTab('bot', document.getElementById('nav-bot')));
        await page.waitForFunction(() => !document.getElementById('boMain').hidden);
        assert.equal(await page.textContent('#boState'), 'Пауза');
        assert.equal(await page.isVisible('#boPause'), true);
        assert.match(await page.textContent('#boPauseText'), /Просадка 85\.00 USDT/);
        assert.equal(await page.inputValue('#bo_ddPausePct'), '8');
        await page.waitForFunction(() => document.querySelectorAll('#boEvents .bo-ev').length);          // журнал читається після стану бота
        assert.equal(await page.$$eval('#boEvents .bo-ev', els => els.length), 3);
        assert.deepEqual(await page.$$eval('#boEvents .bo-ev', els => els.map(e => e.dataset.k)), ['pause', 'trade', 'error']);
        assert.equal(await page.$$eval('#boEvents b', els => els.length), 0);              // текст подій екранується
        assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1));
        const dialogs = []; page.once('dialog', d => { dialogs.push(d.message()); d.accept(); });
        await page.click('#boResume');
        await page.waitForFunction(() => /Паузу знято/.test(document.getElementById('boMsg').textContent));
        assert.match(dialogs[0], /Зняти паузу/);
        assert.deepEqual(saved, [{ resume: true }]);
    }, browser);

    await run('bot tab: losing strategy on auto-pause shows the reason and «Відновити» once; fees are split from price move', async page => {
        await page.setViewportSize({ width: 360, height: 800 });
        await tradeSetup(page);
        const at = new Date().toISOString(), row = { enabled: true, last_run_at: null, last_note: null, settings: { exchange: 'bybit', symbols: ['ETHUSDT'], deposit: 1000, stratN: 20, strat: { denBreak: { p: 'calm', live: true } } },
            strat_pause: { denBreak: { at, note: '«Пробій плотності» на паузі: <b>останні 20 угод</b>.' }, impFade: { from: at } } };
        await botRoutes(page, { row, trades: [{ id: 1, strategy: 'denBreak', status: 'closed', symbol: 'BNBUSDT', side: 'long', qty: 1, entry: 100, exit: 100.1, pnl: -0.01, fee: 0.11, lev: 3, notional: 100, created_at: at, opened_at: at, closed_at: at }] });
        const sent = [];
        await page.route(`**/${SB_HOST}/rest/v1/rpc/bot_strat_resume`, r => {
            if (r.request().method() === 'OPTIONS') return r.fulfill({ status: 200, headers: CORS });
            sent.push(JSON.parse(r.request().postData())); row.strat_pause = { denBreak: { from: at } };
            return r.fulfill({ status: 200, contentType: 'application/json', headers: CORS, body: 'null' });
        });
        await page.evaluate(() => window.openTab('bot', document.getElementById('nav-bot')));
        await page.waitForSelector('[data-id="denBreak"] [data-strat-resume]');
        assert.equal(await page.$$eval('[data-strat-resume]', e => e.length), 1);
        assert.match(await page.textContent('[data-id="denBreak"] .bo-pause'), /<b>останні 20 угод<\/b>/);          // текст екранується
        await page.waitForFunction(() => /комісії −0,11/.test((document.querySelector('[data-id="denBreak"] .st-live-res') || {}).textContent));
        assert.equal(await page.textContent('.br-fee'), 'Рух ціни +0,10 · комісії −0,11 USDT');
        assert.equal(await page.inputValue('#bo_stratN'), '20'); assert.equal(await page.inputValue('#bo_stratLoss'), '2'); assert.equal(await page.inputValue('#bo_tpFeeX'), '0');
        assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1));
        if (process.env.SHOTS) { await page.locator('[data-id="denBreak"]').screenshot({ path: process.env.SHOTS + '/pause.png' }); await page.locator('#brRoot').screenshot({ path: process.env.SHOTS + '/fees.png' }); await page.click('.bo-guards > summary'); await page.locator('.bo-guards').screenshot({ path: process.env.SHOTS + '/guards.png' }); }
        page.once('dialog', d => d.accept());
        await page.click('[data-strat-resume]');
        await page.waitForFunction(() => !document.querySelector('[data-strat-resume]') && /відновлено/.test(document.getElementById('bsMsg').textContent));
        assert.deepEqual(sent, [{ p_strategy: 'denBreak', p_bot: 1 }]);
    }, browser);

    await run('bot tab: catalogue strategy can be switched to live trading — confirm, bot_save once with settings.strat, bos kept', async page => {
        await tradeSetup(page);
        const saved = await botRoutes(page, {
            row: { enabled: true, settings: { exchange: 'bybit', symbols: ['ETHUSDT'], deposit: 1000, bos: { side: 'long', usd: 150 }, strat: { impFade: { p: 'calm', live: true } } }, last_run_at: null, last_note: null },
        });
        const dialogs = [];
        page.on('dialog', d => { dialogs.push(d.message()); d.accept(); });
        await page.evaluate(() => window.openTab('bot', document.getElementById('nav-bot')));
        await page.waitForFunction(() => !document.getElementById('boMain').hidden && document.querySelector('#stGrid [data-id="impFade"] [data-k="live"]'));
        // збережене на сервері: «Затухання імпульсу» торгує, профіль «Спокійний»
        assert.equal(await page.isChecked('#stGrid [data-id="impFade"] [data-live]'), true);
        assert.equal(await page.getAttribute('#stGrid [data-id="impFade"] [data-prof="calm"]', 'aria-checked'), 'true');
        assert.equal(await page.locator('#stGrid [data-id="dca"] [data-live]').count(), 1);
        assert.equal(await page.locator('#stGrid [data-id="denBreak"] [data-live]').count(), 1);
        assert.equal(await page.locator('#stGrid [data-id="denBreak"] [data-coin]').count(), 1);
        // вмикаємо «Пробій рівня» з профілем «Агресивний»
        await page.click('#stGrid [data-id="lvlBreak"] [data-prof="agro"]');
        assert.equal(saved.length, 0);                                   // профіль стратегії, що не торгує, на сервер не йде
        await page.check('#stGrid [data-id="lvlBreak"] [data-live]');
        await page.waitForFunction(() => /Бот торгує цією стратегією/.test(document.querySelector('#stGrid [data-id="lvlBreak"]').textContent));
        assert.match(dialogs[0], /Увімкнути торгівлю стратегією «Пробій рівня» \(профіль «Агресивний»\)/);
        assert.match(dialogs[0], /помічник бота власних нових угод не відкриває/);
        assert.equal(saved.length, 1);
        assert.deepEqual(saved[0].p_settings.strat, { impFade: { p: 'calm', live: true }, lvlBreak: { p: 'agro', live: true } });
        assert.deepEqual(saved[0].p_settings.bos, { side: 'long', usd: 150 });
        assert.equal(saved[0].p_enabled, true);
        assert.match(await page.textContent('#stGrid [data-id="lvlBreak"] .st-badge'), /Торгує на Bybit Demo/);
        // зміна профілю стратегії, що торгує, — одразу на сервер, без питання
        await page.click('#stGrid [data-id="impFade"] [data-prof="mid"]');
        await page.waitForFunction(() => /Профіль збережено/.test(document.querySelector('#stGrid [data-id="impFade"]').textContent));
        assert.equal(saved.length, 2); assert.equal(dialogs.length, 1);
        assert.deepEqual(saved[1].p_settings.strat.impFade, { p: 'mid', live: true });
        // вимкнення — без питання; основне «Зберегти» бота не губить стратегії
        await page.uncheck('#stGrid [data-id="impFade"] [data-live]');
        await page.waitForFunction(() => /більше не входить/.test(document.querySelector('#stGrid [data-id="impFade"]').textContent));
        assert.equal(saved[2].p_settings.strat.impFade.live, false);
        // усереднення: окреме попередження (вхід без сигналу, стоп профілю), зберігається як інші
        await page.click('#stGrid [data-id="dca"] [data-prof="calm"]');
        await page.check('#stGrid [data-id="dca"] [data-live]');
        await page.waitForFunction(() => /Бот торгує цією стратегією/.test(document.querySelector('#stGrid [data-id="dca"]').textContent));
        assert.match(dialogs.at(-1), /Сигналу тут немає: бот одразу купить.*не більше 1000 \$ і не більше депозиту.*у найгіршому випадку .* до 81 \$.*Стоп на біржі на 12 % нижче/);
        assert.deepEqual(saved.at(-1).p_settings.strat.dca, { p: 'calm', live: true });
        await page.click('#boSave');
        await page.waitForFunction(n => document.getElementById('boMsg').textContent.includes('Збережено'), 3);
        assert.deepEqual(saved.at(-1).p_settings.strat.lvlBreak, { p: 'agro', live: true });
        // плотності: лише наживо, у підтвердженні — попередження, що на історії не перевірено
        await page.check('#stGrid [data-id="denBounce"] [data-live]');
        await page.waitForFunction(() => /Бот торгує цією стратегією/.test(document.querySelector('#stGrid [data-id="denBounce"]').textContent));
        assert.match(dialogs.at(-1), /«Відскок від плотності».*стакан Bybit на парах із налаштувань бота раз на хвилину.*не перевірено на історії.*спрощена версія/);
        assert.deepEqual(saved.at(-1).p_settings.strat.denBounce, { p: 'mid', live: true });
    }, browser);

    await run('bot tab: each strategy has its own coins from the whole Bybit list — chips, check, saved with the strategy', async page => {
        await tradeSetup(page);
        const saved = await botRoutes(page, {
            row: { enabled: true, settings: { exchange: 'bybit', symbols: ['ETHUSDT'], deposit: 1000, strat: { trBreak: { p: 'mid', live: true, syms: ['SOLUSDT'] } } }, last_run_at: null, last_note: null },
        });
        const info = [];
        await page.route('**/api.bybit.com/v5/market/instruments-info**', route => {
            const cur = new URL(route.request().url()).searchParams.get('cursor');
            info.push(cur);
            const list = cur ? [{ symbol: 'PEPEUSDT', quoteCoin: 'USDT', status: 'Trading' }]
                : [{ symbol: 'DOGEUSDT', quoteCoin: 'USDT', status: 'Trading' }, { symbol: 'SOLUSDT', quoteCoin: 'USDT', status: 'Trading' },
                    { symbol: 'OLDUSDT', quoteCoin: 'USDT', status: 'Closed' }, { symbol: 'BTCUSDC', quoteCoin: 'USDC', status: 'Trading' }];
            return route.fulfill({ status: 200, contentType: 'application/json', headers: { 'access-control-allow-origin': '*' },
                body: JSON.stringify({ retCode: 0, result: { list, nextPageCursor: cur ? '' : 'p2' } }) });
        });
        page.on('dialog', d => d.accept());
        await page.evaluate(() => window.openTab('bot', document.getElementById('nav-bot')));
        await page.waitForFunction(() => !document.getElementById('boMain').hidden && document.querySelector('#stGrid [data-id="trBreak"] .st-chips'));
        // збережені монети стратегії, що торгує, — з сервера
        assert.deepEqual(await page.$$eval('#stGrid [data-id="trBreak"] .st-chips span', els => els.map(e => e.textContent)), ['SOL']);
        assert.match(await page.textContent('#stGrid [data-id="lvlBreak"] .st-coins'), /не вибрано — бот бере пари з налаштувань бота/);
        // підказка — усі пари USDT Bybit, що торгуються (дві сторінки)
        await page.focus('#stGrid [data-id="lvlBreak"] [data-coin]');
        await page.waitForFunction(() => document.querySelectorAll('#stAll option').length === 3);
        assert.deepEqual(await page.$$eval('#stAll option', els => els.map(e => e.value)), ['DOGE', 'PEPE', 'SOL']);
        assert.deepEqual(info, [null, 'p2']);
        // стратегія не торгує: монети лише в браузері, на сервер нічого
        await page.fill('#stGrid [data-id="lvlBreak"] [data-coin]', 'doge');
        await page.press('#stGrid [data-id="lvlBreak"] [data-coin]', 'Enter');
        await page.fill('#stGrid [data-id="lvlBreak"] [data-coin]', 'NOPE');
        await page.click('#stGrid [data-id="lvlBreak"] [data-add]');
        assert.match(await page.textContent('#stGrid [data-id="lvlBreak"]'), /NOPE: такої пари USDT на Bybit немає/);
        await page.fill('#stGrid [data-id="lvlBreak"] [data-coin]', 'PEPE');
        await page.click('#stGrid [data-id="lvlBreak"] [data-add]');
        assert.deepEqual(await page.$$eval('#stGrid [data-id="lvlBreak"] .st-chips span', els => els.map(e => e.textContent)), ['DOGE', 'PEPE']);
        assert.equal(saved.length, 0);
        // увімкнення — з монетами; у підтвердженні названо монети
        const dialogs = []; page.on('dialog', d => dialogs.push(d.message()));
        await page.check('#stGrid [data-id="lvlBreak"] [data-live]');
        await page.waitForFunction(() => /Бот торгує цією стратегією/.test(document.querySelector('#stGrid [data-id="lvlBreak"]').textContent));
        assert.match(dialogs[0], /на монетах DOGE, PEPE.*на одній монеті — не більше однієї угоди/);
        assert.deepEqual(saved[0].p_settings.strat.lvlBreak, { p: 'mid', live: true, syms: ['DOGEUSDT', 'PEPEUSDT'] });
        assert.deepEqual(saved[0].p_settings.strat.trBreak, { p: 'mid', live: true, syms: ['SOLUSDT'] });
        // стратегія торгує: прибрати монету — одразу на сервер; прибрали всі — ключа syms немає (пари бота)
        await page.click('#stGrid [data-id="trBreak"] [data-rm="SOLUSDT"]');
        await page.waitForFunction(() => /Прибрано SOL\. Бот торгує на них/.test(document.querySelector('#stGrid [data-id="trBreak"]').textContent));
        assert.deepEqual(saved.at(-1).p_settings.strat.trBreak, { p: 'mid', live: true });
        assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1));
    }, browser);

    await run('bot tab: own exits per strategy — collapsed form, units %/NATR/ticks, kept in browser until live, saved with the strategy', async page => {
        await tradeSetup(page);
        const ex = { on: true, sl: { v: 1, u: 'pct' }, tp: { v: 3, u: 'rr' }, grid: 2, gridPct: 60, be: 1, beOff: 0.05, tr: null, trFrom: { v: 2, u: 'natr' }, tmr: 0 };
        const saved = await botRoutes(page, {
            row: { enabled: true, settings: { exchange: 'bybit', symbols: ['ETHUSDT'], deposit: 1000, strat: { trBreak: { p: 'mid', live: true, exits: ex } } }, last_run_at: null, last_note: null },
        });
        page.on('dialog', d => d.accept());
        await page.evaluate(() => window.openTab('bot', document.getElementById('nav-bot')));
        await page.waitForFunction(() => !document.getElementById('boMain').hidden && /Свої виходи: стоп 1 %/.test(document.querySelector('#stGrid [data-id="trBreak"] .st-facts')?.textContent || ''));
        assert.match(await page.textContent('#stGrid [data-id="trBreak"] .st-facts'), /тейк 3 стопа сіткою з 2 \(60 % позиції\), беззбиток після 1-го тейка/);
        assert.equal(await page.locator('#stGrid [data-id="dca"] .st-exits').count(), 0, 'у DCA свої тейк і стоп');
        assert.equal(await page.locator('#stGrid [data-id="denBounce"] .st-exits').count(), 1);
        assert.equal(await page.isVisible('#stGrid [data-id="lvlBreak"] [data-x="tpV"]'), false, 'згорнуто');
        // стратегія не торгує: виходи лише в браузері, перевірка на історії вже бере їх
        await page.click('#stGrid [data-id="lvlBreak"] .st-exits summary');
        assert.equal(await page.inputValue('#stGrid [data-id="lvlBreak"] [data-x="tpV"]'), '2', 'заповнено з профілю');
        await page.check('#stGrid [data-id="lvlBreak"] [data-x="on"]');
        assert.equal(await page.isVisible('#stGrid [data-id="lvlBreak"] [data-x="slV"]'), false, 'стоп за структурою — без відстані');
        await page.selectOption('#stGrid [data-id="lvlBreak"] [data-x="slU"]', 'tick');
        assert.equal(await page.isVisible('#stGrid [data-id="lvlBreak"] [data-x="slV"]'), true);
        await page.fill('#stGrid [data-id="lvlBreak"] [data-x="slV"]', '30');
        await page.selectOption('#stGrid [data-id="lvlBreak"] [data-x="trU"]', 'natr');
        await page.fill('#stGrid [data-id="lvlBreak"] [data-x="trV"]', '1.5');
        await page.click('#stGrid [data-id="lvlBreak"] [data-xsave]');
        await page.waitForFunction(() => /Виходи збережено в цьому браузері/.test(document.querySelector('#stGrid [data-id="lvlBreak"]').textContent));
        assert.match(await page.textContent('#stGrid [data-id="lvlBreak"] .st-facts'), /Свої виходи: стоп 30 тіків.*трейлінг 1,5 NATR/);
        assert.equal(saved.length, 0);
        assert.equal(await page.isVisible('#stGrid [data-id="lvlBreak"] [data-x="tpV"]'), true, 'форма лишилась відкритою');
        // збережено в браузері; без перезавантаження: Chromium записує localStorage на диск із запізненням, і перезавантаження одразу
        // після запису інколи читає старе сховище (як і в «Скинути профіль», profile.js) — це особливість тесту, не форми
        const kept = await page.evaluate(() => JSON.parse(localStorage.getItem('stExits')).lvlBreak);
        assert.equal(kept.on, true); assert.equal(kept.slU, 'tick'); assert.equal(kept.slV, 30);
        // увімкнення торгівлі — разом зі своїми виходами
        await page.check('#stGrid [data-id="lvlBreak"] [data-live]');
        await page.waitForFunction(() => /Бот торгує цією стратегією/.test(document.querySelector('#stGrid [data-id="lvlBreak"]').textContent));
        assert.deepEqual(saved.at(-1).p_settings.strat.lvlBreak.exits.sl, { v: 30, u: 'tick' });
        assert.deepEqual(saved.at(-1).p_settings.strat.lvlBreak.exits.tr, { v: 1.5, u: 'natr' });
        // стратегія торгує: зміна виходів — одразу на сервер; вимкнули свої виходи — ключа exits немає (профіль)
        await page.click('#stGrid [data-id="trBreak"] .st-exits summary');
        assert.equal(await page.inputValue('#stGrid [data-id="trBreak"] [data-x="slV"]'), '1');
        await page.fill('#stGrid [data-id="trBreak"] [data-x="slV"]', '2');
        await page.click('#stGrid [data-id="trBreak"] [data-xsave]');
        await page.waitForFunction(() => /Виходи збережено: бот веде з ними нові угоди/.test(document.querySelector('#stGrid [data-id="trBreak"]').textContent));
        assert.deepEqual(saved.at(-1).p_settings.strat.trBreak.exits.sl, { v: 2, u: 'pct' });
        await page.uncheck('#stGrid [data-id="trBreak"] [data-x="on"]');
        await page.click('#stGrid [data-id="trBreak"] [data-xsave]');
        await page.waitForFunction(() => /Виходи — як у профілі/.test(document.querySelector('#stGrid [data-id="trBreak"]').textContent));
        assert.equal(saved.at(-1).p_settings.strat.trBreak.exits, undefined);
        assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1));
    }, browser);

    await run('bot tab: where to search — whole market, filters with units, exclusions and schedule, saved with the strategy', async page => {
        await tradeSetup(page);
        const saved = await botRoutes(page, {
            row: { enabled: true, settings: { exchange: 'bybit', symbols: ['ETHUSDT'], deposit: 1000, strat: { trBreak: { p: 'mid', live: true, scan: { on: true, flt: [{ m: 'natr', from: 0.8, to: null }] } }, lvlBounce: { p: 'mid', live: false, scan: { on: true, days: 'we' } } } }, last_run_at: null, last_note: null },
        });
        const dialogs = [];
        page.on('dialog', d => { dialogs.push(d.message()); d.accept(); });
        await page.evaluate(() => window.openTab('bot', document.getElementById('nav-bot')));
        const lvl = '#stGrid [data-id="lvlBreak"] ', tr = '#stGrid [data-id="trBreak"] ';
        await page.waitForFunction(() => /Де шукає: свої монети; волатильність \(NATR\) від 0,8 %/.test(document.querySelector('#stGrid [data-id="trBreak"] .st-facts')?.textContent || ''));
        assert.equal(await page.isVisible(lvl + '[data-w="mode"]'), false, 'згорнуто');
        assert.match(await page.textContent('#stGrid [data-id="lvlBounce"] .st-facts'), /Де шукає: свої монети; вихідні/, 'вимкнена стратегія: фільтри із сервера на новому пристрої');
        await page.click(lvl + '.st-scan summary');
        await page.check(lvl + '[data-w="on"]');
        await page.selectOption(lvl + '[data-w="mode"]', 'market');
        assert.equal(await page.isChecked(lvl + '[data-w="on"]'), true, 'перемальовування не губить введене');
        assert.equal(await page.inputValue(lvl + '[data-f="from"]'), '10', 'обсяг — у млн $');
        await page.click(lvl + '[data-fadd]');
        await page.locator(lvl + '[data-f="m"]').nth(1).selectOption('chg24');
        await page.locator(lvl + '[data-f="from"]').nth(1).fill('5');
        await page.locator(lvl + '[data-f="to"]').nth(1).fill('-2,5');
        await page.click(lvl + '[data-wsave]');
        assert.match(await page.textContent(lvl + '[data-werr]'), /Фільтр 2 .*«від» більше за «до»/);
        assert.equal(saved.length, 0);
        await page.locator(lvl + '[data-f="from"]').nth(1).fill('-10');
        await page.fill(lvl + '[data-w="bl"]', 'pepe, doge');
        await page.selectOption(lvl + '[data-w="days"]', 'wd');
        await page.check(lvl + '[data-ses="sEu"]');
        await page.click(lvl + '[data-wsave]');
        await page.waitForFunction(() => /Пошук збережено в цьому браузері/.test(document.querySelector('#stGrid [data-id="lvlBreak"]').textContent));
        assert.equal(saved.length, 0, 'стратегія не торгує — на сервер нічого');
        assert.match(await page.textContent(lvl + '.st-facts'), /весь ринок Bybit; обсяг за 24 год від 10 млн \$; зміна ціни за 24 год від −10 до −2,5 %; без PEPE, DOGE; будні; Європа 07–16 UTC/);
        assert.equal(await page.locator(lvl + '.st-coins').count(), 0, 'на всьому ринку свій список не потрібен');
        await page.check(lvl + '[data-live]');
        await page.waitForFunction(() => /Бот торгує цією стратегією/.test(document.querySelector('#stGrid [data-id="lvlBreak"]').textContent));
        assert.match(dialogs[0], /з усього ринку Bybit \(до 15 за запуск/);
        assert.deepEqual(saved.at(-1).p_settings.strat.lvlBreak.scan, { on: true, mode: 'market', flt: [{ m: 'vol24', from: 1e7, to: null }, { m: 'chg24', from: -10, to: -2.5 }],
            bl: ['PEPEUSDT', 'DOGEUSDT'], days: 'wd', ses: ['sEu'] });
        assert.deepEqual(saved.at(-1).p_settings.strat.trBreak.scan.flt, [{ m: 'natr', from: 0.8, to: null }], 'інша стратегія не загубила свого');
        // стратегія торгує: вимкнули — одразу на сервер, ключа scan немає
        await page.click(tr + '.st-scan summary');
        await page.uncheck(tr + '[data-w="on"]');
        await page.click(tr + '[data-wsave]');
        await page.waitForFunction(() => /Свої фільтри вимкнено\. Збережено/.test(document.querySelector('#stGrid [data-id="trBreak"]').textContent));
        assert.equal(saved.at(-1).p_settings.strat.trBreak.scan, undefined);
        // усереднення: фільтри є, всього ринку немає
        await page.click('#stGrid [data-id="dca"] .st-scan summary');
        assert.equal(await page.locator('#stGrid [data-id="dca"] [data-w="mode"]').count(), 0);
        assert.equal(await page.isVisible('#stGrid [data-id="dca"] [data-fadd]'), true);
        assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1), 'без горизонтального прокручування');
        if (process.env.SHOT) await page.locator(lvl.trim()).screenshot({ path: process.env.SHOT + '/sr-m.png' });
    }, browser);

    await run('bot tab: constructor — any strategy, own numbers over a ready profile, limits, history check, saved with the strategy, 360 px', async page => {
        await tradeSetup(page);
        const now = Math.floor(Date.now() / 60000) * 60000;
        await page.route('**/api.bybit.com/**', route => {
            const u = new URL(route.request().url());
            const end = +(u.searchParams.get('end') || now), n = +u.searchParams.get('limit') || 1;
            const list = Array.from({ length: n }, (_, i) => { const t = end - (end % 60000) - i * 60000, k = t / 60000, c = 100 + 3 * Math.sin(k / 40);
                return [String(t), String(c), String(c + 0.3), String(c - 0.3), String(c), '10', '1000']; });
            return route.fulfill({ status: 200, contentType: 'application/json', headers: { 'access-control-allow-origin': '*' }, body: JSON.stringify({ retCode: 0, retMsg: 'OK', result: { list } }) });
        });
        const saved = await botRoutes(page, {
            row: { enabled: true, settings: { exchange: 'bybit', symbols: ['ETHUSDT'], deposit: 1000, strat: { impFade: { p: 'calm', live: true, own: { ret: 0.4 } } } }, last_run_at: null, last_note: null },
        });
        const dialogs = [];
        page.on('dialog', d => { dialogs.push(d.message()); d.accept(); });
        const open = async () => { await page.evaluate(() => window.openTab('bot', document.getElementById('nav-bot'))); await page.waitForFunction(() => !document.getElementById('boMain').hidden && document.querySelector('#stGrid [data-id="impFade"] [data-live]:checked')); };
        await open();
        const card = '#stGrid [data-id="lvlBreak"]';
        // вибір стратегії: «Злам структури» й усі 9 стратегій каталогу; спершу видно форму «Зламу структури»
        assert.equal(await page.locator('#ocPick option').count(), 10);
        assert.equal(await page.isVisible('#bcForm'), true); assert.equal(await page.isVisible('#ocForm'), false);
        for (const id of ['denBounce', 'denBreak', 'lvlBounce', 'trBounce', 'trBreak', 'impCont', 'dca']) {
            await page.selectOption('#ocPick', id);
            assert.ok(await page.locator('#ocForm .oc-row').count() >= 5, id);
            assert.equal(await page.locator('#ocTest').count(), id.startsWith('den') ? 0 : 1, id);
        }
        // збережене на сервері: «Затухання» торгує зі своїм числом
        assert.equal(await page.getAttribute('#stGrid [data-id="impFade"] [data-prof="own"]', 'aria-checked'), 'true');
        await page.click('#stGrid [data-id="impFade"] [data-own]');
        assert.equal(await page.inputValue('#oc_ret'), '0.4');
        // «Свій» без чисел відкриває конструктор цієї стратегії
        await page.click(card + ' [data-prof="own"]');
        assert.equal(await page.inputValue('#ocPick'), 'lvlBreak'); assert.equal(await page.isVisible('#bcForm'), false);
        await page.fill('#oc_rr', '99'); await page.click('#ocSave');
        assert.match(await page.textContent('#ocState'), /впишіть число від 0,3 до 10/);
        await page.fill('#oc_rr', '3'); await page.fill('#oc_touch', '4');
        assert.equal(await page.locator('#ocForm .oc-row.on').count(), 2);
        await page.click('#ocForm [data-undo="touch"]');
        assert.equal(await page.locator('#ocForm .oc-row.on').count(), 1);
        await page.click('#ocForm [data-base="calm"]');
        assert.equal(await page.inputValue('#oc_rr'), '3');
        // історія: готові профілі й «Свій»
        await page.click('#ocTest');
        await page.waitForSelector('#ocRes .st-res', { timeout: 8000 });
        assert.equal(await page.locator('#ocRes .st-col').count(), 4);
        assert.match(await page.textContent('#ocRes .st-col.on'), /Свій/);
        // стратегія не торгує — лише в браузері
        await page.click('#ocSave');
        await page.waitForFunction(() => /збережено в цьому браузері/.test(document.getElementById('ocMsg').textContent));
        assert.equal(saved.length, 0);
        if (process.env.SHOTS) for (const [w, th] of [[360, 'light'], [1024, 'dark']]) {
            await page.setViewportSize({ width: w, height: 900 }); await page.evaluate(t => { document.documentElement.dataset.theme = t; }, th); await page.waitForTimeout(500);
            await page.locator('section.bc').screenshot({ path: `${process.env.SHOTS}/own-${w}-${th}.png` }); await page.locator(card).screenshot({ path: `${process.env.SHOTS}/own-card-${w}-${th}.png` });
        }
        assert.equal(await page.getAttribute(card + ' [data-prof="own"]', 'aria-checked'), 'true');
        assert.match(await page.textContent(card + ' .st-facts'), /3/);
        // file:// інколи віддає новій сторінці порожнє localStorage (через http такого немає) — підставляємо щойно збережене
        const kept = await page.evaluate(() => ({ stOwn: localStorage.stOwn, stProf: localStorage.stProf }));
        assert.deepEqual(JSON.parse(kept.stOwn).lvlBreak, { on: true, p: 'calm', v: { rr: 3 } });
        await page.addInitScript(k => { for (const [q, v] of Object.entries(k)) if (!localStorage.getItem(q)) localStorage.setItem(q, v); }, kept);
        await page.reload(); await open();
        assert.equal(await page.getAttribute(card + ' [data-prof="own"]', 'aria-checked'), 'true');
        // увімкнення торгівлі: у підтвердженні «Свій», на сервер ідуть основа й лише змінені числа
        await page.check(card + ' [data-live]');
        await page.waitForFunction(() => /Бот торгує цією стратегією/.test(document.querySelector('#stGrid [data-id="lvlBreak"]').textContent));
        assert.match(dialogs.at(-1), /«Пробій рівня» \(профіль «Свій»\)/);
        assert.deepEqual(saved.at(-1).p_settings.strat, { impFade: { p: 'calm', live: true, own: { ret: 0.4 } }, lvlBreak: { p: 'calm', live: true, own: { rr: 3 } } });
        // торгує — конструктор зберігає на сервер; готовий профіль на картці прибирає own
        await page.click(card + ' [data-own]'); await page.fill('#oc_tmr', '60'); await page.click('#ocSave');
        await page.waitForFunction(() => /бот бере його/.test(document.getElementById('ocMsg').textContent));
        assert.deepEqual(saved.at(-1).p_settings.strat.lvlBreak, { p: 'calm', live: true, own: { rr: 3, tmr: 60 } });
        await page.click(card + ' [data-prof="agro"]');
        await page.waitForFunction(() => /Профіль збережено/.test(document.querySelector('#stGrid [data-id="lvlBreak"]').textContent));
        assert.deepEqual(saved.at(-1).p_settings.strat.lvlBreak, { p: 'agro', live: true });
        // відмова сервера: на картці лишається те, з чим бот торгує, введене в конструкторі не губиться
        await page.click('#stGrid [data-id="impFade"] [data-own]'); await page.fill('#oc_ret', '0.7');
        await page.evaluate(() => { window.botSaveStrat = async () => { throw new Error('немає звʼязку'); }; });
        await page.click('#ocSave');
        await page.waitForFunction(() => /Не збережено/.test(document.getElementById('ocMsg').textContent));
        assert.equal(await page.inputValue('#oc_ret'), '0.7');
        assert.match(await page.textContent('#stGrid [data-id="impFade"] .st-facts'), /40|0,4/);
        await page.setViewportSize({ width: 360, height: 800 });
        assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), true);
    }, browser);

    await run('bot tab: what the bot does — watching, setups and missed signals in three tabs, keyboard, 360 px', async page => {
        await tradeSetup(page);
        const at = m => new Date(Date.now() - m * 60e3).toISOString();
        const S = (id, o) => ({ id, strategy: 'lvlBounce', symbol: 'ETHUSDT', side: 'short', price: 3410, level: 3420, outcome: 'skipped', reason: 'slots', note: null, created_at: at(id * 7), ...o });
        const setups = [S(1), S(2, { outcome: 'entered', reason: null }), S(3, { reason: 'price', note: 'ціна вже за стопом <b>або</b> тейком' }), ...Array.from({ length: 20 }, (_, i) => S(4 + i))];
        await botRoutes(page, {
            row: { enabled: true, settings: { exchange: 'bybit', symbols: ['ETHUSDT'], deposit: 1000 }, last_run_at: at(0), last_note: null,
                watch: { at: at(0), why: { code: 'slots', text: 'Стратегії: відкрито 1 з 1 угод.' }, items: [
                    { id: 'dca', sym: null, k: 'text', t: '«Усереднення» чекає вільного місця.' }, { id: 'trBreak', sym: 'ADAUSDT', k: 'noline' },
                    { id: 'impFade', sym: 'BTCUSDT', k: 'move', now: 1.2, need: 4, win: 5, b: 'pause' }, { id: 'lvlBounce', sym: 'ETHUSDT', k: 'level', p: 3420, d: 0.4, dir: -1 }] } },
            setups,
        });
        await page.evaluate(() => window.openTab('bot', document.getElementById('nav-bot')));
        await page.waitForSelector('#bwBody .bw-row');
        assert.match(await page.textContent('.bw-why'), /Нових входів зараз немає.*відкрито 1 з 1/);
        assert.match(await page.locator('#bwBody .bw-row').first().textContent(), /ETH.*Відскок від рівня.*Рівень 3420: до нього 0,4 %, вхід у Short/s);
        assert.equal(await page.locator('#bwBody .bw-row').count(), 4);
        const shot = async n => { if (process.env.SHOTS) for (const [w, th] of [[360, 'light'], [1024, 'dark']]) {
            await page.setViewportSize({ width: w, height: 900 }); await page.evaluate(t => { document.documentElement.dataset.theme = t; }, th); await page.waitForTimeout(400);
            await page.locator('#bwRoot').screenshot({ path: `${process.env.SHOTS}/bw-${n}-${w}.png` });
        } };
        await shot('now');
        await page.focus('#bwT_now'); await page.keyboard.press('ArrowRight');
        assert.equal(await page.getAttribute('#bwT_all', 'aria-selected'), 'true');
        assert.match(await page.textContent('#bwBody'), /23 сигнали за 7 днів, увійшов у 1/);
        assert.equal(await page.locator('#bwBody .bw-row').count(), 15);
        await page.click('#bwBody [data-more]'); assert.equal(await page.locator('#bwBody .bw-row').count(), 23);
        await page.click('#bwT_miss');
        assert.match(await page.textContent('#bwBody'), /Найчастіше: не було вільного місця.*Угод одночасно/s);
        assert.equal(await page.locator('#bwBody .bw-bars li').count(), 2); assert.equal(await page.locator('#bwBody .bw-row b b, #bwBody small b').count(), 0);
        await shot('miss');
        for (const w of [320, 360, 768, 1440]) { await page.setViewportSize({ width: w, height: 800 }); assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), true, String(w)); }
    }, browser);

    await run('bot tab: crowd and big traders per coin, CFTC funds table, setup rows show the crowd, 320 px', async page => {
        await tradeSetup(page);
        const at = m => new Date(Date.now() - m * 60e3).toISOString(), now = Date.now(), pts = f => Array.from({ length: 49 }, (_, i) => ({ timestamp: now - i * 300e3, ...f(i) }));
        const J = body => ({ status: 200, contentType: 'application/json', headers: CORS, body: JSON.stringify(body) });
        await page.route('**/v5/market/account-ratio**', r => r.fulfill(J({ retCode: 0, result: { list: pts(i => ({ buyRatio: i === 48 ? '0.62' : '0.655' })) } })));
        await page.route('**/futures/data/topLongShortPositionRatio**', r => (r.request().url().includes('AGLD') ? r.abort() : r.fulfill(J(pts(() => ({ longAccount: '0.41' }))))));
        await page.route(`**/${SB_HOST}/rest/v1/market_facts**`, r => r.fulfill(J([{ data: { next: 0, list: ['BTC', 'ETH'].map(coin => ({ coin, date: '2026-12-21', g: [{ k: 'am', l: 3952, s: 2066, d: -1051 }, { k: 'lf', l: 4237, s: 9510, d: null }, { k: 'dl', l: 5182, s: 1392, d: 845 }, { k: 'sm', l: 1013, s: 1111, d: 137 }] })) } }])));
        await botRoutes(page, {
            row: { enabled: true, settings: { exchange: 'bybit', symbols: ['BTCUSDT'], deposit: 1000 }, last_run_at: at(0), last_note: null,
                watch: { at: at(0), why: null, items: [{ id: 'lvlBounce', sym: 'ETHUSDT', k: 'nolevel' }, { id: 'impCont', sym: 'AGLDUSDT', k: 'short' }, { id: 'impFade', sym: 'ETHUSDT', k: 'nolevel' }] } },
            setups: [{ id: 1, strategy: 'lvlBounce', symbol: 'ETHUSDT', side: 'short', price: 3410, level: 3420, outcome: 'entered', reason: null, note: null, created_at: at(5), crowd: 65.5, top: 41 }], facts: true,
        });
        await page.evaluate(() => window.openTab('bot', document.getElementById('nav-bot')));
        await page.waitForSelector('#cwCoins .bw-row');
        const rows = await page.locator('#cwCoins .bw-row').allTextContents();
        assert.equal(rows.length, 2); assert.match(rows[0], /ETH.*у різні боки.*Натовп.*65,5 %.*\+3,5 за 4 год.*Великі.*41 %/s); assert.match(rows[1], /AGLD.*Натовп.*65,5 %.*Великі.*немає даних/s); assert.doesNotMatch(rows[1], /різні боки/);
        assert.equal(await page.locator('.cw-funds').count(), 2); assert.match((await page.textContent('.cw-funds')).replace(/\s/g, ' '), /BTC, звіт за 21\.12\.2026.*Керуючі активами3 952.*−1 051.*Хедж-фонди/);
        await page.click('#bwT_all'); assert.match(await page.textContent('#bwBody'), /натовп 65,5 % у Long · великі 41 %/);
        if (process.env.SHOTS) for (const [w, th] of [[360, 'light'], [1024, 'dark']]) {
            await page.setViewportSize({ width: w, height: 900 }); await page.evaluate(t => { document.documentElement.dataset.theme = t; }, th); await page.waitForTimeout(400);
            await page.locator('#cwRoot').screenshot({ path: `${process.env.SHOTS}/cw-${w}.png` });
        }
        for (const w of [320, 360, 768, 1440]) { await page.setViewportSize({ width: w, height: 800 }); assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), true, String(w)); }
    }, browser);

    await run('bot tab: options block shows expected move, expiries and put/call, warns about a big expiry, survives no answer, 320 px', async page => {
        await tradeSetup(page); await botRoutes(page, { row: { enabled: true, settings: { exchange: 'bybit', symbols: ['BTCUSDT'], deposit: 1000 }, last_run_at: new Date().toISOString(), last_note: null } });
        const M = ['JAN', 'FEB', 'MAR', 'APR', 'MAY', 'JUN', 'JUL', 'AUG', 'SEP', 'OCT', 'NOV', 'DEC'], day = n => { const d = new Date(Date.now() + n * 864e5); return `${d.getUTCDate()}${M[d.getUTCMonth()]}${String(d.getUTCFullYear()).slice(2)}`; };
        const J = body => ({ status: 200, contentType: 'application/json', headers: CORS, body: JSON.stringify(body) }), row = (n, oi) => ({ instrument_name: n, open_interest: oi, estimated_delivery_price: 50000 });
        let n = 0, down = true;
        await page.route('**/www.deribit.com/**', r => {
            const u = r.request().url(), eth = u.includes('currency=ETH'); n++;
            if (down) return r.abort();
            if (u.includes('volatility')) return r.fulfill(J({ result: { data: [[Date.now() - 864e5, 0, 0, 0, 64], [Date.now(), 0, 0, 0, 63]] } }));
            return r.fulfill(J({ result: eth ? [row(`ETH-${day(1)}-1500-C`, 1e5), row(`ETH-${day(90)}-1500-P`, 9e5)] : [row(`BTC-${day(1)}-60000-C`, 2e5), row(`BTC-${day(20)}-60000-P`, 1e5), row(`BTC-${day(90)}-60000-C`, 2e5)] }));
        });
        await page.evaluate(() => window.openTab('bot', document.getElementById('nav-bot')));
        await page.waitForSelector('#opRoot:not([hidden])'); await page.locator('#opRoot').scrollIntoViewIfNeeded();
        await page.waitForFunction(() => /Deribit не відповів/.test(document.getElementById('opBody').textContent));
        down = false; await page.clock.install({ time: Date.now() + 3 * 60e3 }); await page.evaluate(() => window.optPanel.sync());
        await page.waitForSelector('.op-table'); const t = (await page.textContent('#opBody')).replace(/\s+/g, ' ');
        assert.match(t, /BTC: .* згорає 40 % усіх опціонів/); assert.doesNotMatch(t, /ETH: .* згорає/); assert.match(t, /Типовий рух за добу±3,3 %±3,3 %/); assert.match(t, /DVOL\)63−1,0 за добу/);
        assert.match(t, /40 % усіх, \$10,0 млрд/); assert.match(t, /Путів на 1 кол0,259,00/);
        const was = n; await page.evaluate(() => window.optPanel.sync()); assert.equal(n, was, 'не частіше ніж раз на 10 хв');
        if (process.env.SHOTS) for (const [w, th] of [[360, 'light'], [1024, 'dark']]) {
            await page.setViewportSize({ width: w, height: 900 }); await page.evaluate(x => { document.documentElement.dataset.theme = x; }, th);
            await page.locator('#opRoot').screenshot({ path: `${process.env.SHOTS}/op-${w}.png` });
        }
        for (const w of [320, 360, 768, 1440]) { await page.setViewportSize({ width: w, height: 800 }); assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), true, String(w)); }
    }, browser);

    await run('bot tab: strategy cards show their own Bybit Demo results for 30 days (count, wins, sum with sign, open coins)', async page => {
        await tradeSetup(page);
        const reqs = [];
        page.on('request', r => { if (r.url().includes('/rest/v1/bot_trades')) reqs.push(decodeURIComponent(r.url())); });
        await botRoutes(page, {
            row: { enabled: true, settings: { exchange: 'bybit', symbols: ['ETHUSDT'], deposit: 1000, strat: { lvlBounce: { p: 'mid', live: true }, trBreak: { p: 'mid', live: true } } }, last_run_at: null, last_note: null },
            trades: [
                { strategy: 'dca', status: 'closed', pnl: '1.25', symbol: 'ETHUSDT', side: 'long', notional: 20, lev: 3, created_at: '2026-12-20T05:30:00Z' },
                { strategy: 'lvlBounce', status: 'closed', pnl: '-0.40', symbol: 'ETHUSDT', side: 'long', notional: 100, lev: 3, created_at: '2026-12-20T07:00:00Z' },
                { strategy: 'lvlBounce', status: 'open', pnl: null, symbol: 'DOGEUSDT', side: 'long', notional: 100, lev: 3, created_at: '2026-12-20T08:00:00Z' },
                { strategy: 'bos', status: 'closed', pnl: '0.10', symbol: 'XUSDT', side: 'short', notional: 100, lev: 3, created_at: '2026-12-20T09:00:00Z' },
            ],
        });
        await page.evaluate(() => window.openTab('bot', document.getElementById('nav-bot')));
        await page.waitForFunction(() => document.querySelector('#stGrid [data-id="dca"] .st-live-res'));
        const res = id => page.textContent(`#stGrid [data-id="${id}"] .st-live-res`);
        assert.match(await res('dca'), /1 угода · 1 у плюс · \+1,25 USDT/);
        assert.match(await res('lvlBounce'), /1 угода · 0 у плюс · −0,40 USDT · зараз відкрита: DOGE/);
        assert.match(await res('trBreak'), /Угод ще не було/);
        assert.equal(await page.getAttribute('#stGrid [data-id="lvlBounce"] .st-live-res', 'class'), 'st-live-res dn');
        assert.equal(await page.locator('#stGrid [data-id="impFade"] .st-live-res').count(), 0);   // не торгує й угод не було
        assert.match(await page.textContent('#stGrid [data-fam="bos"]:not([data-id]) .st-live-res'), /\+0,10 USDT/);
        assert.ok(reqs.some(u => /strategy=not\.is\.null/.test(u) && /created_at=gte\./.test(u)), 'окремий запит угод стратегій за 30 днів');
        assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1));
    }, browser);

    await run('bot tab: results — totals, calendar day opens its deals, split by coins and hours, entry and exit reasons, unknown results, 360 px', async page => {
        await page.setViewportSize({ width: 360, height: 780 });
        await tradeSetup(page);
        const now = new Date(), day = (back, h) => new Date(now.getFullYear(), now.getMonth(), now.getDate() - back, h).toISOString();
        const t = (id, o) => ({ id, status: 'closed', side: 'long', notional: 100, lev: 3, entry: '0.3432', exit: null, pnl: null, reason: 'wall', strategy: 'denBounce', symbol: 'APTUSDT',
            created_at: day(0, 0), opened_at: day(0, 0), closed_at: day(0, 0), wall: { side: 'bid', price: 0.3413, qty: 177231 }, ...o });
        await botRoutes(page, { row: { enabled: true, settings: { exchange: 'bybit', symbols: ['ETHUSDT'], deposit: 1000 }, last_run_at: null, last_note: null }, trades: [
            t(9, { status: 'open', symbol: 'SOLUSDT', closed_at: null, reason: null }),
            t(8), t(7, { pnl: '-0.14', exit: '0.3428' }),
            t(6, { symbol: 'BNBUSDT', strategy: 'denBreak', side: 'short', pnl: '0.30', entry: '453.86', exit: '452.58', reason: 'exchange', level: 453.32, target: 452.58, sl_now: 454.68, wall: null }),
            t(5, { symbol: '<img src=x>USDT', pnl: '-31.5', closed_at: day(10, 5), opened_at: day(10, 4), created_at: day(10, 4) }),
        ] });
        await page.evaluate(() => window.openTab('bot', document.getElementById('nav-bot')));
        await page.waitForFunction(() => document.querySelector('#brList .br-deal'));
        const text = id => page.textContent(id);
        assert.match(await text('#brSum'), /−31,34USDT[\s\S]*4 угоди · у плюс 1 з 3 \(33%\)[\s\S]*1 угода без результату з біржі/);
        await page.click('#brDays [data-days="7"]');
        assert.match(await text('#brSum'), /\+0,16/);
        assert.match(await text('#brList'), /велика заявка на купівлю 0,3413 \(≈ 60 тис\. \$\)[\s\S]*зникла заявка, від якої входили/);
        assert.match(await text('#brList'), /велику заявку на купівлю 453,32 виконано[\s\S]*виконано тейк на біржі/);
        assert.match(await text('#brOpenList'), /SOL[\s\S]*відкрита/);
        assert.match(await text('#brBars'), /BNB[\s\S]*\+0,30[\s\S]*APT[\s\S]*−0,14/);
        await page.click('#brBy [data-by="hour"]');
        assert.match(await text('#brBars'), /00:00–01:00/);
        // день поза вибраним періодом відкривається з календаря; назва монети — лише текст
        const old = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 10);
        if (old.getMonth() !== now.getMonth()) await page.click('#brPrev');
        await page.click(`#brCal [data-day="${old.getFullYear()}-${String(old.getMonth() + 1).padStart(2, '0')}-${String(old.getDate()).padStart(2, '0')}"]`);
        assert.equal(await page.locator('#brList .br-deal').count(), 1);
        assert.match(await text('#brList'), /<img src=x>[\s\S]*−31,50/);
        assert.equal(await page.locator('#brRoot img').count(), 0);
        await page.click('#brDay');
        assert.equal(await page.locator('#brList .br-deal').count(), 3);
        assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), 'без прокрутки вбік на 360 px');
        if (process.env.SHOT) {
            for (const [w, n] of [[360, 'm'], [1280, 'd']]) { await page.setViewportSize({ width: w, height: 900 }); await page.locator('#brRoot').screenshot({ path: `${process.env.SHOT}/br-${n}.png` }); }
            await page.evaluate(() => { document.documentElement.dataset.theme = 'light'; document.documentElement.dataset.tone = 'light'; });
            await page.setViewportSize({ width: 360, height: 900 }); await page.locator('#brRoot').screenshot({ path: `${process.env.SHOT}/br-l.png` });
        }
    }, browser);

    await run('bot tab: strategy «Злам структури» — same sections as the video, saves into settings.bos without touching the bot', async page => {
        await tradeSetup(page);
        const saved = await botRoutes(page, {
            row: { enabled: true, settings: { exchange: 'bybit', symbols: ['ETHUSDT'], deposit: 2000, bos: { side: 'long', usd: 150 } }, last_run_at: null, last_note: null },
        });
        await page.setViewportSize({ width: 360, height: 800 });
        await page.evaluate(() => window.openTab('bot', document.getElementById('nav-bot')));
        await page.waitForFunction(() => !document.getElementById('boMain').hidden && document.querySelectorAll('#bcForm .bc-sec').length === 5);
        assert.deepEqual(await page.$$eval('#bcForm .bc-sec > summary b', els => els.map(e => e.textContent)), ['Де', 'Каскад', 'Вхід', 'Вихід', 'Гроші']);
        assert.match(await page.textContent('#bcForm [data-sec="cascade"] .bc-sum'), /^лонг/);        // збережене з бази
        assert.match(await page.textContent('#bcForm [data-sec="money"] .bc-sum'), /^150 \$ на угоду/);
        assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1));
        // набір «як казав автор»: NATR 2–4, обсяг від 75 млн $
        await page.selectOption('#bcPreset', 'speech'); await page.click('#bcApply');
        assert.match(await page.textContent('#bcForm [data-sec="where"] .bc-sum'), /NATR 2–4 · обсяг від 75 млн \$/);
        // зміна поля й розділу «Шорт → Обидва», третій фільтр, межі виправлено
        await page.click('#bcForm [data-sec="cascade"] > summary');
        await page.click('#bcForm [data-seg="side"][data-v="both"]');
        await page.click('#bcForm [data-add]');
        assert.equal(await page.$$eval('#bcForm .bc-flt', els => els.length), 3);
        await page.click('#bcForm [data-sec="money"] > summary');
        await page.fill('#bcForm [data-k="usd"]', '99999'); await page.press('#bcForm [data-k="usd"]', 'Enter');
        assert.equal(await page.inputValue('#bcForm [data-k="usd"]'), '5000');
        // етап 2: ретест, свої години, таймфрейми, одна монета, розклад сіткою 7 × 24
        await page.click('#bcForm [data-sec="entry"] > summary');
        assert.equal(await page.$$eval('#bcForm [data-k="rtZ"]', els => els.length), 0);           // рядок ретесту схований
        await page.click('#bcForm [data-seg="how"][data-v="retest"]');
        await page.fill('#bcForm [data-k="rtZ"]', '0.4'); await page.press('#bcForm [data-k="rtZ"]', 'Enter');
        assert.match(await page.textContent('#bcForm [data-sec="entry"] .bc-sum'), /на ретесті.*±0,4 NATR/);
        await page.click('#bcForm [data-seg="mode"][data-v="one"]');
        await page.fill('#bcForm [data-k="coin"]', 'sol'); await page.press('#bcForm [data-k="coin"]', 'Enter');
        await page.click('#bcForm [data-seg="days"][data-v="wd"]');
        await page.click('#bcForm [data-addwin]');
        assert.match(await page.textContent('#bcForm [data-sec="where"] .bc-sum'), /^Лише SOL · .* · будні · 18–22 UTC$/);
        assert.equal(await page.$$eval('#bcForm .bc-sched i.on', els => els.length), 5 * 4);
        await page.check('#bcForm [data-k="tfs"][data-v="60"]');
        assert.match(await page.textContent('#bcForm [data-sec="cascade"] .bc-sum'), /на 1 хв, 1 год/);
        await page.$$eval('#bcForm details', els => els.forEach(e => { e.open = true; }));
        assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1));   // усі розділи відкрито
        if (process.env.SHOT) await page.screenshot({ path: process.env.SHOT, fullPage: true });
        await page.click('#bcSave');
        await page.waitForFunction(() => /Стратегію збережено/.test(document.getElementById('bcMsg').textContent));
        assert.equal(saved.length, 1);
        assert.equal(saved[0].p_enabled, true);                                         // стан бота не змінено
        assert.deepEqual(saved[0].p_settings.symbols, ['ETHUSDT']);
        assert.equal(saved[0].p_settings.bos.side, 'both');
        assert.equal(saved[0].p_settings.bos.usd, 5000);
        assert.equal(saved[0].p_settings.bos.flt.length, 3);
        assert.equal(saved[0].p_settings.bos.how, 'retest');
        assert.equal(saved[0].p_settings.bos.coin, 'SOLUSDT');
        assert.deepEqual(saved[0].p_settings.bos.win, [{ a: 18, b: 22 }]);
        assert.deepEqual(saved[0].p_settings.bos.tfs, [1, 60]);
        assert.ok(JSON.stringify(saved[0].p_settings).length < 8000);
        // основне «Зберегти» не губить стратегію
        await page.click('#boSave');
        await page.waitForFunction(() => /Збережено/.test(document.getElementById('boMsg').textContent));
        assert.equal(saved[1].p_settings.bos.side, 'both');
        assert.equal(saved[0].p_settings.bos.live, false);
        // «Торгувати на Bybit Demo»: лише з підтвердженням; відмова — нічого не збережено
        await page.check('#bcLive');
        page.once('dialog', d => d.dismiss());
        await page.click('#bcSave');
        assert.equal(saved.length, 2); assert.equal(await page.isChecked('#bcLive'), false);
        await page.check('#bcLive');
        page.once('dialog', d => { assert.match(d.message(), /Bybit Demo.*100 \$/); d.accept(); });
        await page.click('#bcSave');
        await page.waitForFunction(() => /торгує цією стратегією/.test(document.getElementById('bcMsg').textContent));
        assert.equal(saved[2].p_settings.bos.live, true);
        // 360 px: показано найбільше умовних рядків одразу
        for (const [k, v] of [['how', 'reaction'], ['days', 'own'], ['tgt', 'n'], ['shareMode', 'own'], ['size', 'pct']])
            await page.click(`#bcForm [data-seg="${k}"][data-v="${v}"]`);
        await page.click('#bcForm [data-addwin]'); await page.click('#bcForm [data-addwin]');
        assert.equal(await page.$$eval('#bcForm [data-k="reMove"], #bcForm [data-k="shares"], #bcForm [data-k="pct"], #bcForm [data-k="tgtN"]', els => els.length), 4);
        assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1));
    }, browser);

    // --- серверні алерти у вкладці «Алерти»: Supabase підроблено, правила й Telegram змінюються лише через RPC alert_* ---
    async function alertRoutes(page, { rules = [], tg = null, events = [] } = {}) {
        const db = { rules: [...rules], tg, events: [...events], rpc: [] };
        const ok = (r, body) => r.fulfill({ status: 200, contentType: 'application/json', headers: CORS, body: JSON.stringify(body) });
        await page.route(`**/${SB_HOST}/rest/v1/alert_rules**`, r => ok(r, db.rules));
        await page.route(`**/${SB_HOST}/rest/v1/alert_telegram**`, r => ok(r, db.tg ? [db.tg] : []));
        await page.route(`**/${SB_HOST}/rest/v1/alert_events**`, r => ok(r, db.events));
        await page.route(`**/${SB_HOST}/rest/v1/rpc/alert_*`, r => {
            if (r.request().method() === 'OPTIONS') return r.fulfill({ status: 200, headers: CORS });
            const name = new URL(r.request().url()).pathname.split('/').pop(), b = JSON.parse(r.request().postData() || '{}');
            db.rpc.push({ name, body: b });
            if (name === 'alert_save') {
                const row = { id: b.p_id || db.rules.length + 1, name: b.p_name, type: b.p_type, params: b.p_params, scope: b.p_scope, telegram: b.p_telegram, cooldown_min: b.p_cooldown, active: true, last_fired_at: null };
                db.rules = b.p_id ? db.rules.map(x => (x.id === b.p_id ? row : x)) : [...db.rules, row];
                return ok(r, row.id);
            }
            if (name === 'alert_delete') { db.rules = db.rules.filter(x => x.id !== b.p_id); return ok(r, null); }
            if (name === 'alert_tg_save') { db.tg = { chat_id: b.p_chat, token_hint: b.p_token.slice(-4), test_requested_at: '2026-12-16T12:00:00Z', last_ok_at: null, last_error: null }; return ok(r, null); }
            return ok(r, null);
        });
        return db;
    }

    await run('server alerts: a formation rule is saved with its filters and shown in plain words', async page => {
        await tradeSetup(page);
        const db = await alertRoutes(page);
        await page.evaluate(() => window.openTab('alerts', document.getElementById('nav-alerts')));
        await page.waitForSelector('#saMain:not([hidden])');
        assert.equal(await page.isVisible('#sa_form'), false);
        await page.selectOption('#saType', 'formation');
        assert.equal(await page.isVisible('[data-form-note]'), true);
        assert.equal(await page.inputValue('#sa_style'), 'long');
        await page.selectOption('#sa_form', 'double'); await page.selectOption('#sa_side', 'short'); await page.fill('#saSyms', 'BTC, eth');
        if (process.env.SHOTS) { await page.setViewportSize({ width: 360, height: 800 }); await page.locator('#saForm').scrollIntoViewIfNeeded(); await page.screenshot({ path: `${process.env.SHOTS}/form-alert.png` }); assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)); }
        await page.click('#saSave');
        await page.waitForFunction(() => /Подвійна вершина/.test(document.getElementById('saRules').textContent));
        const b = db.rpc.find(x => x.name === 'alert_save').body;
        assert.deepEqual([b.p_type, b.p_params, b.p_scope], ['formation', { form: 'double', style: 'long', side: 'short' }, { mode: 'list', symbols: ['BTCUSDT', 'ETHUSDT'] }]);
        assert.match(await page.textContent('#saRules'), /Подвійна вершина \/ дно, 15m, SHORT/);
        await page.click('#saRules [data-sa="edit"]');
        assert.equal(await page.inputValue('#sa_form'), 'double'); assert.equal(await page.inputValue('#sa_side'), 'short');
    }, browser);

    await run('server alerts: without a session only the sign-in hint is shown', async page => {
        await tradeSetup(page, { session: null });
        await page.evaluate(() => window.openTab('alerts', document.getElementById('nav-alerts')));
        await page.waitForTimeout(300);
        assert.equal(await page.isVisible('#saMain'), false);
        assert.match(await page.textContent('#saGate'), /Увійдіть в акаунт Scope/);
        assert.equal(await page.locator('#saType option').count(), 11);
    }, browser);

    await run('server alerts: add, edit and delete a rule via RPC; Telegram token goes once and leaves the page', async page => {
        const calls = await tradeSetup(page);
        const db = await alertRoutes(page, { events: [{ id: 5, rule_name: 'Фандинг', symbol: 'ETHUSDT', text: 'Фандинг 0.2000% (поріг ±0.1%)', created_at: '2026-12-16T11:00:00Z' }] });
        await page.evaluate(() => window.openTab('alerts', document.getElementById('nav-alerts')));
        await page.waitForFunction(() => !document.getElementById('saMain').hidden);
        assert.match(await page.textContent('#saEvents'), /ETH.*Фандинг 0\.2000%/);
        assert.match(await page.textContent('#saTgState'), /не підключено/);
        // поля залежать від умови: для сплеску обсягу — лише множник
        await page.selectOption('#saType', 'volume_spike');
        assert.equal(await page.isVisible('#sa_mult'), true); assert.equal(await page.isVisible('#sa_price'), false);
        await page.selectOption('#saType', 'price_change');
        await page.fill('#saName', 'Рух'); await page.fill('#sa_pct', '2.5'); await page.selectOption('#sa_period', '5m');
        await page.fill('#saSyms', 'eth, sol'); await page.click('#saSave');
        await page.waitForFunction(() => /Алерт додано/.test(document.getElementById('saMsg').textContent));
        await page.waitForFunction(() => /зміна ≥/.test(document.getElementById('saRules').textContent));   // список перечитується після збереження
        const add = db.rpc.find(c => c.name === 'alert_save');
        assert.equal(add.body.p_id, null); assert.equal(add.body.p_type, 'price_change');
        assert.deepEqual(add.body.p_params, { pct: 2.5, period: '5m', dir: 'any' });
        assert.deepEqual(add.body.p_scope, { mode: 'list', symbols: ['ETHUSDT', 'SOLUSDT'] });
        assert.match(await page.textContent('#saRules'), /зміна ≥ 2\.5% за 5 хв/);
        // зміна: форма заповнюється, зберігається з тим самим id
        await page.click('#saRules [data-sa="edit"]');
        assert.equal(await page.inputValue('#saSyms'), 'ETH, SOL');
        await page.fill('#sa_pct', '4'); await page.click('#saSave');
        await page.waitForFunction(() => /Алерт змінено/.test(document.getElementById('saMsg').textContent));
        await page.waitForFunction(() => /зміна ≥ 4%/.test(document.getElementById('saRules').textContent));
        assert.equal(db.rpc.filter(c => c.name === 'alert_save')[1].body.p_id, 1);
        // перетин ціни потребує одну монету
        await page.selectOption('#saType', 'price_cross'); await page.fill('#sa_price', '100'); await page.fill('#saSyms', 'BTC, ETH'); await page.click('#saSave');
        assert.match(await page.textContent('#saMsg'), /одну монету/);
        // трендова лінія: поля лише для неї; час і ціна двох точок доходять у правило, відредагована форма показує той самий час
        await page.selectOption('#saType', 'trend_cross');
        assert.equal(await page.isVisible('#sa_t1'), true); assert.equal(await page.isVisible('#sa_price'), false);
        await page.fill('#saSyms', 'BTC'); await page.fill('#sa_t1', '2026-12-16T10:00:05'); await page.fill('#sa_p1', '100'); await page.click('#saSave');
        assert.match(await page.textContent('#saMsg'), /двох різних точок/);
        await page.fill('#sa_t2', '2026-12-16T11:00:05'); await page.fill('#sa_p2', '101'); await page.click('#saSave');
        await page.waitForFunction(() => /трендову лінію/.test(document.getElementById('saRules').textContent));
        const tr = db.rpc.filter(c => c.name === 'alert_save').pop().body;
        assert.equal(tr.p_type, 'trend_cross'); assert.equal(tr.p_params.t2 - tr.p_params.t1, 3600e3); assert.deepEqual([tr.p_params.p1, tr.p_params.p2], [100, 101]);
        await page.locator('#saRules [data-sa="edit"]').last().click();
        assert.deepEqual([await page.inputValue('#sa_t1'), await page.inputValue('#sa_p2')], ['2026-12-16T10:00:05', '101']);
        page.once('dialog', d => d.accept());
        await page.locator('#saRules [data-sa="del"]').last().click();
        await page.waitForFunction(() => !/трендову/.test(document.getElementById('saRules').textContent));
        // Telegram: токен поле очищується після відправки
        await page.fill('#saTgTok', '123456789:' + 'A'.repeat(35)); await page.fill('#saTgChat', '42'); await page.click('#saTgSave');
        await page.waitForFunction(() => /Підключено: чат 42/.test(document.getElementById('saTgState').textContent));
        assert.equal(await page.inputValue('#saTgTok'), '');
        assert.equal(db.rpc.find(c => c.name === 'alert_tg_save').body.p_chat, '42');
        // видалення з підтвердженням
        page.once('dialog', d => d.accept());
        await page.click('#saRules [data-sa="del"]');
        await page.waitForFunction(() => /ще немає/.test(document.getElementById('saRules').textContent));
        assert.match(await page.textContent('#saMsg'), /Алерт видалено/);
        assert.equal(calls.exchange.length, 0);
    }, browser);

    await run('voice: alerts are spoken from any tab after the switch is on, old ones are not, the choice survives a reload', async page => {
        await page.addInitScript(() => {
            window.__said = [];
            window.SpeechSynthesisUtterance = function (t) { this.text = t; };
            Object.defineProperty(window, 'speechSynthesis', { value: { getVoices: () => [{ lang: 'en-US' }], speak: u => { if (u.volume) window.__said.push(u.lang + '|' + u.text); }, cancel() {} } });
            const real = window.setInterval; window.setInterval = (f, ms, ...a) => real(f, ms === 30000 ? 300 : ms, ...a);
        });
        const ev = (id, text) => ({ id, rule_name: 'Рух', symbol: 'ETHUSDT', text, created_at: '2026-12-25T07:00:00Z' });
        await tradeSetup(page, { url: `http://127.0.0.1:${port}/` });
        const db = await alertRoutes(page, { events: [ev(5, 'старе')] });
        await page.evaluate(() => window.openTab('alerts', document.getElementById('nav-alerts')));
        await page.waitForFunction(() => /старе/.test(document.getElementById('saEvents').textContent));
        assert.match(await page.textContent('#saVoiceNote'), /Вимкнено/);
        await page.check('#saVoice');
        assert.match(await page.textContent('#saVoiceNote'), /Українського голосу на пристрої немає/);
        if (process.env.SHOT) { await page.locator('#saVoice').scrollIntoViewIfNeeded(); await page.screenshot({ path: process.env.SHOT + '/voice.png' }); }
        await page.evaluate(() => window.openTab('charts', document.getElementById('nav-charts')));
        db.events = [ev(6, 'Фандинг 0.2000% (поріг ±0.1%)'), ...db.events];
        await page.waitForFunction(() => window.__said.length >= 2);
        await page.waitForTimeout(700);
        assert.deepEqual(await page.evaluate(() => window.__said), ['uk-UA|Озвучування увімкнено', 'uk-UA|ETH: Фандинг 0.2%, поріг плюс мінус 0.1%']);
        await page.reload();
        await page.waitForTimeout(900);                                      // перше читання після перезавантаження — без голосу
        assert.equal(await page.isChecked('#saVoice'), true); assert.deepEqual(await page.evaluate(() => window.__said), []);
        db.events = [ev(7, 'зміна 3%'), ...db.events];
        await page.waitForFunction(() => window.__said.length === 1);
    }, browser);

    await run('listings: counts, a 30-day chart and new coins since the last visit; a click opens the coin', async page => {
        const now = Date.now(), DAY = 86400000;
        await page.addInitScript(() => { window.WebSocket = class { close() {} }; if (!sessionStorage.getItem('seeded')) { localStorage.setItem('cs_listings_v1', JSON.stringify({ symbols: ['OLDUSDT', 'MIDUSDT'] })); sessionStorage.setItem('seeded', '1'); } });
        await page.route('**/api/v3/**', r => r.abort());
        await page.route('**/fapi/v1/**', r => r.abort());
        await page.route('**/api.bybit.com/**', r => r.abort());
        const J = (r, b) => r.fulfill({ status: 200, contentType: 'application/json', headers: { 'access-control-allow-origin': '*' }, body: JSON.stringify(b) });
        await page.route('**/fapi/v1/exchangeInfo', r => J(r, { symbols: [
            { symbol: 'NEWUSDT', contractType: 'PERPETUAL', quoteAsset: 'USDT', status: 'TRADING', onboardDate: now - 3 * 3600e3 },
            { symbol: 'MIDUSDT', contractType: 'PERPETUAL', quoteAsset: 'USDT', status: 'TRADING', onboardDate: now - 5 * DAY },
            { symbol: 'OLDUSDT', contractType: 'PERPETUAL', quoteAsset: 'USDT', status: 'TRADING', onboardDate: now - 200 * DAY }] }));
        await page.route('**/v5/market/instruments-info**', r => J(r, { retCode: 0, result: { nextPageCursor: '', list: [
            { symbol: 'NEWUSDT', contractType: 'LinearPerpetual', quoteCoin: 'USDT', status: 'Trading', launchTime: String(now - 2 * 3600e3) },
            { symbol: 'BYBUSDT', contractType: 'LinearPerpetual', quoteCoin: 'USDT', status: 'Trading', launchTime: String(now - 10 * DAY) }] } }));
        await page.goto(PAGE + '#listings');
        await page.waitForFunction(() => document.querySelectorAll('#lsBody tr[data-sym]').length === 3);
        const rows = await page.$$eval('#lsBody tr[data-sym]', trs => trs.map(t => t.dataset.sym + (t.classList.contains('ls-new') ? '*' : '')));
        assert.deepEqual(rows, ['NEWUSDT*', 'MIDUSDT', 'BYBUSDT*']);
        assert.match(await page.textContent('#lsBody tr[data-sym="NEWUSDT"]'), /Binance.*Bybit/);
        const counts = await page.$$eval('#lsCounts tr', trs => trs.map(tr => [...tr.children].map(td => td.textContent.trim()).join(' ')));
        assert.deepEqual(counts, ['Binance 1 2 2', 'Bybit 1 1 2', 'Разом 2 3 4']);
        await page.selectOption('#lsEx', 'bybit');
        assert.equal((await page.$$('#lsBody tr[data-sym]')).length, 2);
        await page.click('#lsBody tr[data-sym="NEWUSDT"]');
        assert.equal(await page.$eval('#view-coins', e => e.classList.contains('hidden')), false);
    }, browser);

    await run('psychology: a library rule is added, a due reminder pops up over any tab and is dismissed', async page => {
        await page.addInitScript(() => { window.WebSocket = class { close() {} }; });
        await page.route('**/api/v3/**', r => r.abort());
        await page.route('**/fapi/v1/**', r => r.abort());
        await page.route('**/api.bybit.com/**', r => r.abort());
        await page.goto(PAGE + '#psych'); await page.waitForTimeout(300);
        assert.equal(await page.locator('#psLib li').count(), 12);
        await page.click('#psLib [data-lib="0"]');
        assert.match(await page.textContent('#psList'), /Стоп ставлю до входу/);
        assert.equal(await page.textContent('#psLib [data-lib="0"]'), 'Є');
        // своє правило на весь день, щоб тест не залежав від години
        await page.fill('#psText', 'Пауза після двох стопів'); await page.fill('#psEvery', '5');
        await page.fill('#psFrom', '00:00'); await page.fill('#psTo', '23:59');
        await page.click('#psSave');
        assert.match(await page.textContent('#psCount'), /2 з 10/);
        await goTab(page, 'charts');
        await page.evaluate(() => window.psychTick());
        await page.waitForFunction(() => !document.getElementById('psToast').hidden);
        assert.match(await page.textContent('#psToastText'), /Пауза після двох стопів|Стоп ставлю/);
        for (let i = 0; i < 2 && await page.isVisible('#psToast'); i++) await page.click('#psToastOk');
        await page.evaluate(() => window.psychTick());
        assert.equal(await page.isVisible('#psToast'), false, 'наступне — лише через 5 хв');
        await page.reload(); await page.waitForTimeout(300);
        assert.match(await page.textContent('#psList'), /Пауза після двох стопів/);
    }, browser);

    await run('constructor: a click in the coin list switches the linked chart and order book; layout export and import', async page => {
        await liveSetup(page);
        await page.route('**/fapi/v1/depth**', r => r.fulfill({ status: 200, contentType: 'application/json', headers: { 'access-control-allow-origin': '*' },
            body: JSON.stringify({ bids: [['99.9', '50'], ['99.8', '10']], asks: [['100.1', '20'], ['100.2', '5']] }) }));
        await page.evaluate(() => window.openTab('cons', document.getElementById('nav-cons')));
        await page.waitForFunction(() => document.querySelectorAll('#cnGrid .cn-slot').length === 3);
        assert.deepEqual(await page.$$eval('#cnGrid .cn-w', s => s.map(x => x.value)), ['chart', 'list', 'book']);
        await page.waitForSelector('#cnGrid tr[data-pick="ETHUSDT"]');
        await page.waitForFunction(() => /99\.9/.test(document.querySelector('#cnGrid .cn-book') ? document.querySelector('#cnGrid .cn-book').textContent : ''));
        await page.click('#cnGrid tr[data-pick="ETHUSDT"]');
        await page.waitForFunction(() => document.querySelector('#cnGrid .cn-slot[data-i="0"] .ch-card').dataset.sym === 'ETHUSDT');
        assert.equal(await page.textContent('#cnGrid .cn-slot[data-i="2"] .cn-sym'), 'ETH');
        // слот без групи не змінюється
        await page.selectOption('#cnGrid .cn-g[data-i="2"]', '');
        await page.click('#cnGrid tr[data-pick="BTCUSDT"]');
        await page.waitForFunction(() => document.querySelector('#cnGrid .cn-slot[data-i="0"] .ch-card').dataset.sym === 'BTCUSDT');
        assert.equal(await page.textContent('#cnGrid .cn-slot[data-i="2"] .cn-sym'), 'ETH');
        await page.click('#cnExport');
        const json = await page.inputValue('#cnJson');
        assert.match(json, /"preset":"main3"/);
        await page.selectOption('#cnPreset', 'six');
        assert.equal(await page.locator('#cnGrid .cn-slot').count(), 6);
        await page.fill('#cnJson', json); await page.click('#cnImport');
        assert.equal(await page.locator('#cnGrid .cn-slot').count(), 3);
        await page.fill('#cnJson', '{"hack":1}'); await page.click('#cnImport');
        assert.match(await page.textContent('#cnMsg'), /не розкладка Scope/);
        await page.reload(); await page.waitForTimeout(500);
        await page.evaluate(() => window.openTab('cons', document.getElementById('nav-cons')));
        assert.equal(await page.$eval('#cnGrid .cn-g[data-i="2"]', s => s.value), '', 'розкладка пережила перезавантаження');
    }, browser);

    await run('simulator: history opens candle by candle, a paper long hits its take', async page => {
        await liveSetup(page);
        const FIVE = 300000;
        await page.route('**/fapi/v1/klines**', route => {
            const u = new URL(route.request().url());
            const end = +u.searchParams.get('endTime');
            if (!end) return route.fallback();
            const last = Math.floor(end / FIVE) * FIVE;
            const body = Array.from({ length: 1000 }, (_, i) => { const t = last - (999 - i) * FIVE, c = 100 + (i > 500 ? (i - 500) * 0.1 : 0); return [t, c - 0.05, c + 0.1, c - 0.1, c, 10, t + FIVE - 1, 1000]; });
            return route.fulfill({ status: 200, contentType: 'application/json', headers: { 'access-control-allow-origin': '*' }, body: JSON.stringify(body) });
        });
        await page.route('**/rest/v1/book_history**', r => {
            const [a, b] = new URL(r.request().url()).searchParams.getAll('t').map(x => +x.split('.')[1]), list = [];
            for (let t = a; t < b; t++) list.push({ t, x: { p: 100, f: [99, 101], w: [[99.9, 5000, 50]], g: [], s: [1, 1, 1, 1, 2000, 1, 1, 1, 1, 1000] } });
            return r.fulfill({ status: 200, contentType: 'application/json', headers: { 'access-control-allow-origin': '*' }, body: JSON.stringify(list) });
        });
        await page.evaluate(() => window.openTab('sim', document.getElementById('nav-sim')));
        assert.equal(await page.isDisabled('#smPlay'), true);
        await page.fill('#smSym', 'eth');
        await page.click('#smLoad');
        await page.waitForFunction(() => /ETH\/USDT, 5m: 1000 свічок/.test(document.getElementById('smMsg').textContent));
        const total = async () => +(await page.$eval('#smCard', c => c.dataset.view)).split(',')[2];
        const t0 = await total();
        assert.ok(t0 > 100 && t0 < 1000, 'майбутнє приховане: ' + t0);
        await page.click('#smStep');
        assert.equal(await total(), t0 + 1);
        await page.waitForFunction(() => /покупці \$2M .*продавці \$1M .*великих заявок 1/.test(document.getElementById('smBook').textContent));
        await page.fill('#smTp', '1');
        await page.click('#smLong');
        assert.match(await page.textContent('#smPos'), /LONG від/);
        for (let k = 0; k < 70 && !(await page.textContent('#smTrades')).includes('тейк'); k++) await page.click('#smStep10');
        assert.match(await page.textContent('#smTrades'), /тейк.*\+1\.00%/s);
        assert.match(await page.textContent('#smStats'), /Угод 1/); await shotOf(page, '#view-sim', 'sim');
        await page.click('#smBack');
        assert.match(await page.textContent('#smTrades'), /тейк/, 'крок назад не скасовує угоду');
    }, browser);

    await run('profile menu: shows the Scope account with a masked email and 2FA, leads to «Торгівля» and signs out', async page => {
        const calls = await tradeSetup(page);
        await page.click('#pfBtn');
        await page.waitForFunction(() => /2FA ✓/.test(document.getElementById('pfAcct').textContent));
        const line = await page.textContent('#pfAcct');
        assert.match(line, /m…@example\.com/); assert.doesNotMatch(line, /me@example/);
        assert.equal(await page.isVisible('#pfSignOut'), true);
        await page.click('#pfSignOut');
        await page.waitForFunction(() => /Гість/.test(document.getElementById('pfAcct').textContent));
        assert.ok(calls.auth.some(c => c.path === '/auth/v1/logout'));
        await page.click('#pfMenu [data-go="trade"] >> nth=1');                       // «Біржі й ключі» → вкладка «Торгівля»
        assert.equal(await page.isVisible('#pfMenu'), false);
        assert.equal(await page.$eval('#view-trade', e => e.classList.contains('hidden')), false);
    }, browser);

    await run('profile menu: signed in without 2FA asks to confirm 2FA', async page => {
        await tradeSetup(page, { session: fakeSession('aal1', VERIFIED) });
        await page.click('#pfBtn');
        await page.waitForFunction(() => /потрібна 2FA/.test(document.getElementById('pfAcct').textContent));
        assert.match(await page.textContent('#pfLoginLbl'), /Підтвердити 2FA/);
    }, browser);
    const msg = page => page.textContent('#trMsg');

    await run('trade: without a session only the login form is shown and nothing is sent anywhere', async page => {
        const calls = await tradeSetup(page, { session: null });
        assert.equal(await page.isVisible('#trLogin'), true);
        assert.equal(await page.isVisible('#trMfa'), false);
        assert.equal(await page.isVisible('#trKeys'), false);
        assert.equal(await page.locator('#trBuy').count(), 0);
        assert.match(await page.textContent('#trBody'), /Увійдіть або створіть акаунт/);
        assert.deepEqual([calls.exchange.length, calls.auth.length, calls.rpc.length], [0, 0, 0]);
    }, browser);

    await run('trade: signed in without 2FA shows only the 2FA block (no keys, no order form)', async page => {
        const calls = await tradeSetup(page, { session: fakeSession('aal1', []) });
        assert.equal(await page.isVisible('#trMfa'), true);
        assert.equal(await page.isVisible('#trMfaStart'), true);
        assert.equal(await page.isVisible('#trKeys'), false);
        assert.equal(await page.isVisible('#trLogin'), false);
        assert.equal(await page.locator('#trBuy').count(), 0);
        assert.equal(calls.exchange.length, 0);
    }, browser);

    await run('trade: sign-in sends the credentials once, clears the password field and keeps it out of state and storage', async page => {
        const calls = await tradeSetup(page, { session: null });
        await page.fill('#trEmail', 'me@example.com'); await page.fill('#trPass', 'S3cret-pass-XYZ');
        await page.click('#trLogin button[type="submit"]'); await page.waitForTimeout(500);
        const tokens = calls.auth.filter(c => c.path === '/auth/v1/token');
        assert.equal(tokens.length, 1);
        assert.deepEqual([tokens[0].body.email, tokens[0].body.password], ['me@example.com', 'S3cret-pass-XYZ']);
        assert.equal(await page.inputValue('#trPass'), '');
        const leaked = await page.evaluate(() => JSON.stringify(window.tradeState) + JSON.stringify(Object.entries(localStorage)));
        assert.equal(leaked.includes('S3cret-pass-XYZ'), false);
        assert.equal(await page.isVisible('#trMfa'), true);                                 // далі — 2FA
        assert.equal(await page.isVisible('#trLogin'), false);
        assert.equal(calls.exchange.length, 0);
    }, browser);

    await run('trade: enabling 2FA shows the QR and secret, a correct code unlocks the key form', async page => {
        const calls = await tradeSetup(page, { session: fakeSession('aal1', []), conns: [] });
        await page.click('#trMfaStart'); await page.waitForTimeout(400);
        assert.equal(await page.isVisible('#trMfaEnroll'), true);
        assert.match(await page.textContent('#trSecretTxt'), /JBSWY3DPEHPK3PXP/);
        assert.match(await page.getAttribute('#trQr', 'src'), /^data:image\/svg\+xml/);
        await page.fill('#trTotp', '123 456');
        await page.click('#trMfaForm button[type="submit"]'); await page.waitForTimeout(500);
        const verify = calls.auth.find(c => c.path.endsWith('/verify'));
        assert.equal(verify.body.code, '123456');
        assert.equal(await page.isVisible('#trKeys'), true);
        assert.equal(await page.isVisible('#trMfa'), false);
        assert.equal(await page.inputValue('#trTotp'), '');
    }, browser);

    await run('trade: a wrong 2FA code is rejected before sending (not 6 digits)', async page => {
        const calls = await tradeSetup(page, { session: fakeSession('aal1', VERIFIED) });
        await page.fill('#trTotp', '12ab');
        await page.click('#trMfaForm button[type="submit"]'); await page.waitForTimeout(300);
        assert.equal(calls.auth.filter(c => c.path.endsWith('/verify')).length, 0);
        assert.match(await page.textContent('#trAuthMsg'), /6 цифр/);
    }, browser);

    await run('trade: keys go to the server via ex_save once, the inputs are cleared and the secret never stays in the page', async page => {
        const calls = await tradeSetup(page, { conns: [] });
        assert.equal(await page.isVisible('#trKeys'), true);
        await page.fill('#trKey', 'AbCdEfGh12345678'); await page.fill('#trSecret', 'ZyXwVuTsRq9876543210');
        await page.click('#trKeyForm button[type="submit"]'); await page.waitForTimeout(700);
        assert.equal(calls.rpc.length, 1);
        assert.deepEqual(calls.rpc[0], { name: 'ex_save', body: { p_key: 'AbCdEfGh12345678', p_secret: 'ZyXwVuTsRq9876543210', p_exchange: 'bybit' } });
        assert.equal(await page.inputValue('#trKey'), ''); assert.equal(await page.inputValue('#trSecret'), '');
        assert.deepEqual(calls.exchange, [{ exchange: 'bybit', action: 'check' }]);         // одразу перевірка ключа, без ордерів
        const leaked = await page.evaluate(() => JSON.stringify(window.tradeState) + JSON.stringify(Object.entries(localStorage)) + document.body.innerText);
        assert.equal(leaked.includes('ZyXwVuTsRq9876543210'), false);
        assert.equal(leaked.includes('AbCdEfGh12345678'), false);
    }, browser);

    await run('trade: keys can only be saved with 2FA; empty fields send nothing', async page => {
        const calls = await tradeSetup(page, { conns: [] });
        await page.click('#trKeyForm button[type="submit"]'); await page.waitForTimeout(300);
        assert.equal(calls.rpc.length, 0);
        assert.match(await msg(page), /обидва ключі/);
    }, browser);

    await run('trade: deleting keys asks for confirmation and calls ex_delete only after it', async page => {
        const calls = await tradeSetup(page);
        page.once('dialog', d => d.dismiss());
        await page.click('#trKeyDel'); await page.waitForTimeout(300);
        assert.equal(calls.rpc.length, 0);
        page.once('dialog', d => d.accept());
        await page.click('#trKeyDel'); await page.waitForTimeout(500);
        assert.deepEqual(calls.rpc, [{ name: 'ex_delete', body: { p_exchange: 'bybit' } }]);
        assert.match(await page.textContent('#trBody'), /не збережено/);
    }, browser);

    await run('trade: a key that is not active (or cannot trade) gives no order form', async page => {
        const calls = await tradeSetup(page, { conns: [{ ...ACTIVE, status: 'invalid' }] });
        assert.equal(await page.locator('#trBuy').count(), 0);
        assert.match(await page.textContent('#trBody'), /не приймає збережені ключі/);
        assert.equal(calls.exchange.length, 0);
    }, browser);

    await run('trade: an order sends the exact body (with a link) once, shows the confirmation and is NOT retried on failure', async page => {
        const seen = [];
        const calls = await tradeSetup(page, { fn: b => (b.action === 'order' ? { status: 502, json: { error: 'ab not enough', code: 110007 } } : null) });
        acceptDialogs(page, seen);
        await page.fill('#trSym', 'ethusdt'); await page.fill('#trNotional', '150'); await page.fill('#trLev', '5');
        await page.click('#trBuy'); await page.waitForTimeout(500);
        const orders = calls.exchange.filter(b => b.action === 'order');
        assert.equal(orders.length, 1);                                                   // жодних автоповторів
        const { link, ...rest } = orders[0];
        assert.match(link, LINK_RE);
        assert.deepEqual(rest, { exchange: 'bybit', action: 'order', symbol: 'ETHUSDT', side: 'BUY', notional: 150, leverage: 5 });
        assert.match(seen[0], /Bybit Demo/i); assert.match(seen[0], /БЕЗ СТОПА/);
        assert.match(await msg(page), /Недостатньо коштів на демо-рахунку/);
        assert.equal(calls.exchange.filter(b => b.action === 'positions').length, 1);     // після помилки показуємо справжні позиції
    }, browser);

    await run('trade: cancelling the confirmation sends nothing', async page => {
        const calls = await tradeSetup(page);
        page.on('dialog', d => d.dismiss());
        await page.fill('#trSym', 'ETHUSDT');
        await page.click('#trSell'); await page.waitForTimeout(300);
        assert.equal(calls.exchange.length, 0);
        assert.match(await msg(page), /Скасовано/);
    }, browser);

    await run('trade: invalid input is rejected before anything is sent (size above the cap)', async page => {
        const calls = await tradeSetup(page);
        page.on('dialog', d => d.accept());
        await page.fill('#trSym', 'ETHUSDT'); await page.fill('#trNotional', '99999');
        await page.click('#trBuy'); await page.waitForTimeout(200);
        assert.match(await msg(page), /Сума ордера/);
        assert.equal(calls.exchange.length, 0);
    }, browser);

    await run('trade: success shows the server fill and refreshes positions; Bybit is the default exchange', async page => {
        const calls = await tradeSetup(page, {
            fn: b => (b.action === 'order' ? { status: 200, json: { ok: true, order: { symbol: 'ETHUSDT', side: 'BUY', qty: 0.08, price: 1712.3456, approx: false } } }
                : b.action === 'positions' ? { status: 200, json: { ok: true, positions: [{ symbol: 'ETHUSDT', amt: 0.08, entry: 1712.3, mark: 1713, pnl: 0.05, lev: 3 }] } } : null)
        });
        page.on('dialog', d => d.accept());
        await page.fill('#trSym', 'ETHUSDT');
        await page.click('#trBuy'); await page.waitForTimeout(500);
        assert.match(await msg(page), /Виконано: купівля 0\.08 ETHUSDT за 1712\.3456/);
        assert.match(await page.textContent('#trBody'), /Закрити/);
        assert.ok(calls.exchange.every(b => b.exchange === 'bybit'));
    }, browser);

    await run('trade: closing a position sends only the pair after confirmation', async page => {
        const calls = await tradeSetup(page, {
            fn: b => (b.action === 'positions' ? { status: 200, json: { ok: true, positions: [{ symbol: 'ETHUSDT', amt: 0.08, entry: 1712.3, mark: 1713, pnl: 0.05, lev: 3 }] } }
                : b.action === 'close' ? { status: 200, json: { ok: true, closed: true, order: { price: 1714 } } } : null)
        });
        page.on('dialog', d => d.accept());
        await page.click('[data-act="positions"]'); await page.waitForTimeout(300);
        await page.click('[data-act="close"]'); await page.waitForTimeout(400);
        assert.deepEqual(calls.exchange.filter(b => b.action === 'close'), [{ exchange: 'bybit', action: 'close', symbol: 'ETHUSDT' }]);
        assert.match(await msg(page), /Позицію закрито/);
    }, browser);

    await run('trade: server 403 «mfa required» shows the 2FA instruction', async page => {
        await tradeSetup(page, { fn: () => ({ status: 403, json: { error: 'mfa required' } }) });
        await page.click('[data-act="positions"]'); await page.waitForTimeout(300);
        assert.match(await msg(page), /Google Authenticator/);
    }, browser);

    await run('trade: strings from the server are escaped (positions and error text)', async page => {
        await tradeSetup(page, {
            fn: b => (b.action === 'positions'
                ? { status: 200, json: { ok: true, positions: [{ symbol: '<img src=x onerror="window.__xss=1">', amt: 1, entry: 1, mark: 1, pnl: 0, lev: 1 }] } }
                : { status: 502, json: { error: '<b id="pwn">boom</b>' } })
        });
        await page.click('[data-act="positions"]'); await page.waitForTimeout(300);
        assert.equal(await page.evaluate(() => window.__xss), undefined);
        assert.match(await page.textContent('#trBody'), /<img src=x/);                   // видно як текст
        await page.click('[data-act="check"]'); await page.waitForTimeout(300);
        assert.equal(await page.locator('#pwn').count(), 0);
        assert.match(await msg(page), /<b id="pwn">boom<\/b>/);
    }, browser);

    await run('trade: typed pair, sum and leverage survive «Позиції» and a validation error (no silent reset)', async page => {
        await tradeSetup(page);
        await page.fill('#trSym', 'ethusdt'); await page.fill('#trNotional', '150'); await page.fill('#trLev', '5');
        await page.click('[data-act="positions"]'); await page.waitForTimeout(300);
        assert.equal(await page.inputValue('#trSym'), 'ETHUSDT');
        assert.equal(await page.inputValue('#trNotional'), '150');
        assert.equal(await page.inputValue('#trLev'), '5');
        await page.fill('#trNotional', '99999');
        await page.click('#trBuy'); await page.waitForTimeout(200);
        assert.equal(await page.inputValue('#trSym'), 'ETHUSDT');
        assert.equal(await page.inputValue('#trNotional'), '99999');
    }, browser);

    await run('trade: a blocked pair gets no order and no close button, and the list persists', async page => {
        const seen = [];
        const calls = await tradeSetup(page, {
            fn: b => (b.action === 'positions' ? { status: 200, json: { ok: true, positions: [{ symbol: 'BTCUSDT', amt: 0.1, entry: 60000, mark: 60100, pnl: 10, lev: 3 }] } } : null)
        });
        acceptDialogs(page, seen);
        await page.fill('#trBlock', 'btc/usdt, SOLUSDT');
        await page.fill('#trSym', 'BTCUSDT');
        await page.click('#trBuy'); await page.waitForTimeout(300);
        assert.match(await msg(page), /заблоковано/);
        assert.equal(seen.length, 0);                                                     // підтвердження навіть не показували
        await page.click('[data-act="positions"]'); await page.waitForTimeout(300);
        assert.match(await page.textContent('#trBody'), /заблоковано вами/);
        assert.equal(await page.locator('[data-act="close"]').count(), 0);
        assert.equal(calls.exchange.filter(b => b.action === 'order' || b.action === 'close').length, 0);
        assert.equal(await page.evaluate(() => localStorage.getItem('cs_trade_block_v1')), 'btc/usdt, SOLUSDT');
    }, browser);

    await run('trade: a timeout is an UNKNOWN outcome: the order is sent once and its fate is read by link, never re-sent', async page => {
        const calls = await tradeSetup(page, { fn: b => (b.action === 'order' ? { status: 200, json: { ok: true }, delay: 1500 } : null) });
        page.on('dialog', d => d.accept());
        await page.evaluate(() => { window.tradeState.timeoutMs = 200; });
        await page.fill('#trSym', 'ETHUSDT');
        await page.click('#trBuy'); await page.waitForTimeout(900);
        const orders = calls.exchange.filter(b => b.action === 'order'), lookups = calls.exchange.filter(b => b.action === 'status');
        assert.equal(orders.length, 1);
        assert.equal(lookups.length, 1);
        assert.deepEqual([lookups[0].symbol, lookups[0].link], [orders[0].symbol, orders[0].link]);   // той самий ідентифікатор
        assert.match(await msg(page), /Біржа поки не бачить цього ордера/);
        assert.equal(calls.exchange.filter(b => b.action === 'positions').length, 1);
    }, browser);

    await run('trade: when the exchange confirms the order by link after a lost reply, the user is told it was executed', async page => {
        const calls = await tradeSetup(page, {
            fn: b => (b.action === 'order' ? { abort: true }
                : b.action === 'status' ? { status: 200, json: { ok: true, order: { symbol: 'ETHUSDT', side: 'BUY', qty: 0.08, price: 1712.3, status: 'Filled' } } } : null)
        });
        page.on('dialog', d => d.accept());
        await page.fill('#trSym', 'ETHUSDT');
        await page.click('#trBuy'); await page.waitForTimeout(700);
        assert.match(await msg(page), /біржа підтвердила: ордер виконано — купівля 0\.08 ETHUSDT/);
        assert.equal(calls.exchange.filter(b => b.action === 'order').length, 1);
    }, browser);

    await run('trade: if nothing can be read after a lost reply the user is told to check the exchange manually', async page => {
        const calls = await tradeSetup(page, { fn: b => (b.action === 'order' ? { abort: true } : { status: 502, raw: '<html>Bad gateway</html>' }) });
        page.on('dialog', d => d.accept());
        await page.fill('#trSym', 'ETHUSDT');
        await page.click('#trBuy'); await page.waitForTimeout(700);
        const text = await msg(page);
        assert.match(text, /Результат невідомий/);
        assert.match(text, /вручну/);
        assert.doesNotMatch(text, /не виконала/);
        assert.equal(calls.exchange.filter(b => b.action === 'order').length, 1);
    }, browser);

    await run('trade: a 200 reply that carries an error is shown as an error, not as a fill', async page => {
        await tradeSetup(page, { fn: b => (b.action === 'order' ? { status: 200, json: { error: 'order too small: min 5.00 USDT' } } : null) });
        page.on('dialog', d => d.accept());
        await page.fill('#trSym', 'ETHUSDT');
        await page.click('#trBuy'); await page.waitForTimeout(400);
        assert.doesNotMatch(await msg(page), /Виконано/);
        assert.match(await msg(page), /мінімум 5\.00 USDT/);
    }, browser);

    await run('trade: after a refusal the exchange is asked by link; if it shows the order the user is told so', async page => {
        const calls = await tradeSetup(page, {
            fn: b => (b.action === 'order' ? { status: 502, json: { error: 'exchange request failed' } }
                : b.action === 'status' ? { status: 200, json: { ok: true, order: { symbol: 'ETHUSDT', side: 'BUY', qty: 0.08, price: 1712.3 } } } : null)
        });
        page.on('dialog', d => d.accept());
        await page.fill('#trSym', 'ETHUSDT');
        await page.click('#trBuy'); await page.waitForTimeout(500);
        assert.match(await msg(page), /біржа показує ордер/);
        assert.equal(calls.exchange.filter(b => b.action === 'order').length, 1);
    }, browser);

    await run('trade: the 2FA secret is not kept in state and the QR is cleared after verification', async page => {
        await tradeSetup(page, { session: fakeSession('aal1', []), conns: [] });
        await page.click('#trMfaStart'); await page.waitForTimeout(400);
        assert.equal((await page.evaluate(() => JSON.stringify(window.tradeState))).includes('JBSWY3DPEHPK3PXP'), false);
        await page.fill('#trTotp', '123456');
        await page.click('#trMfaForm button[type="submit"]'); await page.waitForTimeout(500);
        assert.equal(await page.textContent('#trSecretTxt'), '');
        assert.equal(await page.getAttribute('#trQr', 'src'), null);
    }, browser);

    await run('trade: the function\'s own JSON error is a definite refusal', async page => {
        await tradeSetup(page, { fn: b => (b.action === 'order' ? { status: 502, json: { error: 'order too small: min 5.00 USDT' } } : null) });
        page.on('dialog', d => d.accept());
        await page.fill('#trSym', 'ETHUSDT');
        await page.click('#trBuy'); await page.waitForTimeout(400);
        assert.match(await msg(page), /Біржа ордер не виконала/);
        assert.match(await msg(page), /мінімум 5\.00 USDT/);
    }, browser);

    await run('trade: the 🛒 button on a formation only prefills the pair and never sends an order', async page => {
        const calls = await tradeSetup(page);
        await page.evaluate(() => window.openTrade({ symbol: 'SOLUSDT', side: 'short' }));
        await page.waitForTimeout(500);
        assert.equal(await page.inputValue('#trSym'), 'SOLUSDT');
        assert.match(await page.textContent('#trBody'), /Сигнал: SOLUSDT SHORT/);
        assert.equal(calls.exchange.length, 0);
    }, browser);

    await run('trade: sign-out calls the auth server and returns to the login form', async page => {
        const calls = await tradeSetup(page);
        await page.click('#trSignOut'); await page.waitForTimeout(500);
        assert.ok(calls.auth.some(c => c.path === '/auth/v1/logout'));
        assert.equal(await page.isVisible('#trLogin'), true);
        assert.equal(await page.locator('#trBuy').count(), 0);
    }, browser);

    // --- вкладка «Порівняння»: Binance наживо (підроблений потік) + знімки чотирьох бірж (підроблені) ---
    const cmpSnap = (ex, price, { ageMs = 60000, extra = [] } = {}) => ({
        ts: Date.now() - ageMs, ex,
        coins: [
            { s: 'BTCUSDT', last: price, chg24h: 1.5, volUsd: 5e9, oiUsd: 1e9, fund: ex === 'gate' ? -0.0002 : 0.0001 },
            { s: 'SOLUSDT', last: 150, chg24h: 2, volUsd: 1e9, oiUsd: 1e8, fund: 0.0001 },
            ...extra
        ],
        walls: { BTCUSDT: { mid: price, bids: [], asks: [{ px: price * 1.001, usd: 750000, dist: 0.1 }] } }
    });
    async function cmpSetup(page, { snaps = {}, failEx = [] } = {}) {
        const hits = { n: 0, by: {} };
        await liveSetup(page);
        const prices = { okx: 100.5, bitget: 99.5, gate: 100.2, mexc: 100.0 };
        await page.route('**/raw.githubusercontent.com/**', route => {
            const ex = (new URL(route.request().url()).pathname.match(/\/data\/([a-z]+)\/latest\.json$/) || [])[1];
            hits.n++; hits.by[ex] = (hits.by[ex] || 0) + 1;
            const body = snaps[ex] || cmpSnap(ex, prices[ex]);
            const status = failEx.includes(ex) ? 404 : 200;
            return route.fulfill({ status, contentType: 'application/json', headers: { 'access-control-allow-origin': '*' }, body: JSON.stringify(body) });
        });
        await page.evaluate(() => window.openTab('cmp', document.getElementById('nav-cmp')));
        await page.waitForTimeout(700);
        return hits;
    }
    const cmpRow = (page, ex) => page.$eval(`#cmBody tr[data-ex="${ex}"]`, tr => tr.textContent.replace(/\s+/g, ' '));

    await run('compare: one coin on five exchanges, deviations from the median, spread and funding spread', async page => {
        await cmpSetup(page);
        assert.equal(await page.locator('#cmBody tr').count(), 5);
        assert.match(await cmpRow(page, 'okx'), /\$100\.5/);
        assert.match(await cmpRow(page, 'bitget'), /\$99\.5/);
        assert.match(await cmpRow(page, 'bitget'), /-0\.\d\d%/);                         // нижче медіани
        assert.match(await cmpRow(page, 'okx'), /\+0\.\d\d%/);                           // вище медіани
        assert.match(await cmpRow(page, 'gate'), /-0\.0200%/);                           // фандинг Gate
        assert.match(await cmpRow(page, 'okx'), /\$750K|\$750\.0K|750/);                  // стіна
        assert.match(await page.textContent('#cmSummary'), /Розкид цін/);
        assert.match(await page.textContent('#cmSummary'), /Різниця фандингу/);
        assert.match(await cmpRow(page, 'binance'), /наживо/);
        assert.equal(await page.textContent('#cmCount'), '5 з 5 бірж зі свіжими даними');
    }, browser);

    await run('compare: profit for my amount from seven order books, fees are subtracted, nothing is asked before the button', async page => {
        await cmpSetup(page);
        await booksSetup(page);
        let depth = 0;
        await page.route('**/fapi.binance.com/fapi/v1/depth**', r => { depth++; return r.fulfill({ status: 200, contentType: 'application/json', headers: { 'access-control-allow-origin': '*' }, body: JSON.stringify({ bids: [['99.9', '100']], asks: [['100.1', '100']] }) }); });
        await page.waitForTimeout(200);
        assert.equal(depth, 0);
        await page.click('#arGo');
        await page.waitForFunction(() => /продати на Bybit/.test(document.getElementById('arBest').textContent));     // «після комісій» є і в тексті до розрахунку
        assert.match(await page.textContent('#arState'), /4 з 7 бірж/);
        assert.match(await page.textContent('#arNote'), /Монети немає: Gate, Hyperliquid/);
        assert.match(await page.textContent('#arNote'), /OKX \(HTTP 503\)/);
        const before = await page.textContent('#arBest');
        await page.click('#arPanel summary');
        await page.fill('#arFees [data-fee="bybit"]', '1'); await page.dispatchEvent('#arFees [data-fee="bybit"]', 'change');
        assert.notEqual(await page.textContent('#arBest'), before);
        await page.fill('#arUsd', '900000'); await page.dispatchEvent('#arUsd', 'change');
        assert.match(await page.textContent('#arBest'), /немає заявок/);
        await page.setViewportSize({ width: 360, height: 780 });
        assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), 'на 360 px сторінка не їде вбік');
    }, browser);

    await run('compare: another coin by short name; a coin outside Binance top-40 or missing on an exchange is explained', async page => {
        await cmpSetup(page, { snaps: { mexc: cmpSnap('mexc', 100, { extra: [] }) } });
        await page.fill('#cmSym', 'sol');
        await page.click('#cmForm button[type="submit"]'); await page.waitForTimeout(200);
        assert.equal(await page.inputValue('#cmSym'), 'SOLUSDT');
        assert.match(await cmpRow(page, 'binance'), /немає серед топ-40/);
        assert.match(await cmpRow(page, 'okx'), /\$150/);
        await page.fill('#cmSym', 'NOPEUSDT');
        await page.click('#cmForm button[type="submit"]'); await page.waitForTimeout(200);
        assert.match(await cmpRow(page, 'okx'), /монети немає на цій біржі/);
        assert.match(await page.textContent('#cmSummary'), /хоча б із двох бірж/);
    }, browser);

    await run('compare: a stale snapshot is shown with its age but is left out of the median and the spread', async page => {
        await cmpSetup(page, { snaps: { gate: cmpSnap('gate', 120, { ageMs: 40 * 60000 }) } });
        const gate = await cmpRow(page, 'gate');
        assert.match(gate, /застарілі/);
        assert.match(gate, /\$120/);
        assert.doesNotMatch(await page.textContent('#cmSummary'), /GATE/i);                  // 120 не потрапило ні в розкид, ні в різницю фандингу
        assert.equal(await page.textContent('#cmCount'), '4 з 5 бірж зі свіжими даними');
    }, browser);

    await run('compare: an exchange whose file cannot be loaded shows its error while the others still work', async page => {
        await cmpSetup(page, { failEx: ['mexc'] });
        assert.match(await cmpRow(page, 'mexc'), /HTTP 404/);
        assert.match(await cmpRow(page, 'okx'), /\$100\.5/);
        assert.equal(await page.textContent('#cmCount'), '4 з 5 бірж зі свіжими даними');
    }, browser);

    await run('compare: the chosen coin is remembered and nothing is requested until the tab is opened', async page => {
        await liveSetup(page);
        let n = 0;
        await page.route('**/raw.githubusercontent.com/**', route => { n++; return route.fulfill({ status: 404, body: '' }); });
        await page.waitForTimeout(400);
        assert.equal(n, 0);
        await page.evaluate(() => window.openTab('cmp', document.getElementById('nav-cmp')));
        await page.fill('#cmSym', 'eth'); await page.click('#cmForm button[type="submit"]');
        await page.reload(); await page.waitForTimeout(500);
        assert.equal(await page.inputValue('#cmSym'), 'ETHUSDT');
    }, browser);

    await run('csp: requests to hosts outside the allowlist are blocked, allowed hosts are not', async page => {
        await page.route('**/api/v3/**', r => r.abort());
        await page.goto(PAGE); await page.waitForTimeout(300);
        page.removeAllListeners('console');                                   // тут порушення очікуване
        const res = await page.evaluate(() => new Promise(resolve => {
            const seen = [];
            document.addEventListener('securitypolicyviolation', e => seen.push(e.violatedDirective + ' ' + e.blockedURI));
            fetch('https://evil.example/steal').catch(() => {});
            fetch('https://ozffbhmfyoerdiosbfqq.supabase.co/auth/v1/health').catch(() => {});
            setTimeout(() => resolve(seen), 400);
        }));
        assert.equal(res.length, 1);
        assert.match(res[0], /^connect-src https:\/\/evil\.example/);
        assert.equal(await page.evaluate(() => document.querySelector('meta[http-equiv="Content-Security-Policy"]').content.includes("object-src 'none'")), true);
        assert.equal(await page.evaluate(() => document.querySelectorAll('[onclick],[onchange]').length), 0);        // у розмітці немає inline-обробників
        assert.equal(await page.evaluate(() => !document.querySelector('meta[http-equiv="Content-Security-Policy"]').content.match(/script-src[^;]*unsafe-inline/)), true);
    }, browser);

    // --- пряме читання OKX / Bitget / Gate з браузера (відповіді підроблено) ---
    const okxLive = { tickers: { code: '0', data: [
        { instId: 'BTC-USDT-SWAP', last: '60000', open24h: '57000', volCcy24h: '1000' },
        { instId: 'SOL-USDT-SWAP', last: '150', open24h: '150', volCcy24h: '100' }] },
        oi: { code: '0', data: [{ instId: 'BTC-USDT-SWAP', oiUsd: '1800000000' }] } };
    async function liveExSetup(page, { snap, withMexc = false } = {}) {
        const hits = await okxSetup(page, snap ? { snap } : undefined);
        hits.live = { okx: 0, bitget: 0, gate: 0, mexc: 0 };
        const ok = body => ({ status: 200, contentType: 'application/json', headers: { 'access-control-allow-origin': '*' }, body: JSON.stringify(body) });
        await page.route('**/www.okx.com/api/v5/market/tickers**', r => { hits.live.okx++; return r.fulfill(ok(okxLive.tickers)); });
        await page.route('**/www.okx.com/api/v5/public/open-interest**', r => r.fulfill(ok(okxLive.oi)));
        await page.route('**/api.bitget.com/**', r => { hits.live.bitget++; return r.fulfill(ok({ code: '00000', data: [{ symbol: 'BTCUSDT', lastPr: '61000', change24h: '0.02', usdtVolume: '4e9', holdingAmount: '1000', fundingRate: '0.0001', deliveryTime: null }] })); });
        await page.route('**/api.gateio.ws/**', r => { hits.live.gate++; return r.fulfill(ok([{ contract: 'BTC_USDT', last: '60500', change_percentage: '1.5', volume_24h_quote: '5e9', funding_rate: '-0.0002', total_size: '100000', mark_price: '60500', quanto_multiplier: '0.0001' }])); });
        await page.route('**/contract.mexc.com/**', r => { hits.live.mexc++; return r.abort(); });
        return hits;
    }

    await run('live exchange: the comparison tab shows live rows as «наживо» and MEXC from the snapshot with its age', async page => {
        await liveExSetup(page);
        await page.evaluate(() => window.openTab('cmp', document.getElementById('nav-cmp')));
        await page.waitForTimeout(800);
        assert.match(await cmpRow(page, 'okx'), /наживо/);
        assert.match(await cmpRow(page, 'bitget'), /\$61,?000/);
        assert.match(await cmpRow(page, 'gate'), /наживо/);
        assert.doesNotMatch(await cmpRow(page, 'mexc'), /наживо/);
        assert.match(await cmpRow(page, 'mexc'), /хв/);
    }, browser);

    await run('installable site: manifest and icons are served next to the page and are linked from it', async page => {
        await page.route('**/api/v3/**', r => r.abort());
        await page.goto('http://127.0.0.1:' + port + '/'); await page.waitForTimeout(300);
        const res = await page.evaluate(async () => {
            const link = rel => document.querySelector(`link[rel="${rel}"]`).href;
            const mUrl = link('manifest');
            const manifest = await fetch(mUrl).then(r => r.json());
            const urls = [link('apple-touch-icon'), ...manifest.icons.map(i => new URL(i.src, mUrl).href)];
            const codes = await Promise.all(urls.map(u => fetch(u).then(r => r.status)));
            return { name: manifest.short_name, codes, title: document.title };
        });
        assert.equal(res.name, 'Okavo Scope');
        assert.ok(res.codes.length >= 4 && res.codes.every(c => c === 200), JSON.stringify(res.codes));
        assert.equal(res.title, 'Okavo Scope — скринер криптовалют');
    }, browser);

    server.close();

    await browser.close();
})();
