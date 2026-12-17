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

async function run(name, fn, browser) {
    if (process.env.ONLY && !name.includes(process.env.ONLY)) return;   // ONLY=trade node tests/smoke.js — лише потрібні тести
    const page = await browser.newPage({ viewport: { width: 390, height: 800 } });
    const errors = [];
    page.on('pageerror', e => errors.push(e.message));
    page.on('console', m => { if (/Content Security Policy|violates the following/i.test(m.text())) errors.push('CSP: ' + m.text().slice(0, 200)); });
    await page.route('**/api.bybit.com/**', r => r.abort());           // запасне джерело Bybit: без мережі, якщо тест не підмінить сам
    try { await fn(page); assert.deepEqual(errors, [], 'page errors'); console.log('ok   ' + name); }
    catch (e) { console.error('FAIL ' + name + ': ' + e.message); process.exitCode = 1; }
    finally { await page.close(); }
}

(async () => {
    const browser = await chromium.launch();

    await run('offline: demo badge shown, backtest renders', async page => {
        await page.route('**/api/v3/**', r => r.abort());
        await page.goto(PAGE); await page.waitForTimeout(1200);
        assert.equal(await page.$eval('#demoBadge', e => e.classList.contains('hidden')), false);
        assert.match(await page.textContent('#demoBadge'), /ДЕМО/);
        await page.evaluate(() => window.openTab('backtest', document.getElementById('nav-backtest')));
        await page.waitForTimeout(400);
        assert.ok((await page.$$('#btLog > div')).length > 0);
    }, browser);

    await run('live: demo badge hidden, 1000 candles', async page => {
        await mockBinance(page);
        await page.goto(PAGE); await page.waitForTimeout(1200);
        assert.equal(await page.$eval('#demoBadge', e => e.classList.contains('hidden')), true);
        assert.equal(await page.evaluate(() => app.candles.length), 1000);
    }, browser);

    await run('race: stale response for old symbol is discarded', async page => {
        await mockBinance(page, { slowBtc: true });
        await page.goto(PAGE); await page.waitForTimeout(200);
        await page.evaluate(() => window.changeSymbol('ETHUSDT'));
        await page.waitForTimeout(1800);
        assert.match(await page.textContent('#topPrice'), /2,9|3,0/);   // ~$3000, не $80000
    }, browser);

    await run('coin select lists all COINS and follows screener choice', async page => {
        await mockBinance(page);
        await page.goto(PAGE); await page.waitForTimeout(500);
        assert.equal((await page.$$('#coinSelect option')).length, await page.evaluate(() => COINS.length));
        await page.evaluate(() => window.changeSymbol('NEARUSDT'));
        assert.equal(await page.inputValue('#coinSelect'), 'NEARUSDT');
    }, browser);

    await run('telegram: HTTP 401 is reported as failure', async page => {
        await mockBinance(page);
        await page.route('https://api.telegram.org/**', r => r.fulfill({ status: 401, contentType: 'application/json',
            headers: { 'access-control-allow-origin': '*' }, body: '{"ok":false,"description":"Unauthorized"}' }));
        await page.goto(PAGE);
        await page.evaluate(() => window.openTab('alerts', document.getElementById('nav-alerts')));
        await page.fill('#tgTok', 'x'); await page.fill('#tgCid', '1');
        await page.evaluate(() => window.sendTgTest()); await page.waitForTimeout(400);
        assert.match(await page.textContent('#tgStatus'), /Unauthorized/);
    }, browser);

    await run('refresh tick does not duplicate an in-flight request', async page => {
        let klineCalls = 0;
        // графік іде спершу у ф'ючерси: рахуємо перший запит ланцюжка (1h-свічки), решта хостів і потік скрінера — обрив
        await page.route('**/fapi/v1/klines**', async route => {
            if (new URL(route.request().url()).searchParams.get('interval') === '1h') klineCalls++;
            await new Promise(r => setTimeout(r, 500));
            await route.abort();
        });
        await page.route('**/api/v3/**', r => r.abort());
        await page.route('**/fapi/v1/ticker/**', r => r.abort());
        await page.goto(PAGE); await page.waitForTimeout(100);
        assert.equal(klineCalls, 1);
        await page.evaluate(() => { window.loadMainData(); window.loadMainData(); });
        await page.waitForTimeout(100);
        assert.equal(klineCalls, 1);   // обидва виклики пропущено: запит для цієї пари вже летить
    }, browser);

    await run('screener: real analysis from klines (breakout + RSI), no heuristic text', async page => {
        await page.route('**/api/v3/**', async route => {
            const u = new URL(route.request().url());
            const sym = u.searchParams.get('symbol');
            let body;
            if (u.pathname.endsWith('/ticker/24hr') && !sym) body = [{ symbol: 'BTCUSDT', lastPrice: '110', priceChangePercent: '0.1', quoteVolume: '5e8' }];
            else if (u.pathname.endsWith('/klines')) {
                // 100 плоских свічок і різкий пробій вгору; остання (незакрита) свічка відкидається
                body = Array.from({ length: 101 }, (_, i) => i < 99 ? [i, 100, 101, 99, 100, 1] : i === 99 ? [i, 102, 112, 102, 110, 1] : [i, 110, 111, 109, 110, 1]);
            } else body = [];
            await route.fulfill({ status: 200, contentType: 'application/json', headers: { 'access-control-allow-origin': '*' }, body: JSON.stringify(body) });
        });
        await page.goto(PAGE); await page.waitForTimeout(300);
        await page.evaluate(() => window.openTab('screener', document.getElementById('nav-screener')));
        await page.waitForTimeout(800);
        const row = await page.$eval('#scrBody tr', tr => tr.textContent.replace(/\s+/g, ' '));
        assert.match(row, /BTCUSDT/);
        assert.match(row, /Пробій 20-св\. макс\./);
        assert.match(row, /RSI \d+/);
        assert.match(row, /Bull FVG/);
    }, browser);


    await run('screener rescans when timeframe changes and shows it in the header', async page => {
        const intervals = [];
        await page.route('**/api/v3/**', async route => {
            const u = new URL(route.request().url());
            const sym = u.searchParams.get('symbol');
            if (u.pathname.endsWith('/klines') && sym === 'BTCUSDT') intervals.push(u.searchParams.get('interval'));
            const body = u.pathname.endsWith('/klines') ? klines(sym, +u.searchParams.get('limit'))
                : sym ? { priceChangePercent: '1', quoteVolume: '1e8' } : [{ symbol: 'BTCUSDT', lastPrice: '1', priceChangePercent: '1', quoteVolume: '1e8' }];
            await route.fulfill({ status: 200, contentType: 'application/json', headers: { 'access-control-allow-origin': '*' }, body: JSON.stringify(body) });
        });
        await page.goto(PAGE); await page.waitForTimeout(300);
        await page.evaluate(() => window.openTab('screener', document.getElementById('nav-screener')));
        await page.waitForTimeout(600);
        assert.match(await page.textContent('#scrTfBadge'), /1H/);
        await page.evaluate(() => window.changeTF('4h', '240', document.querySelectorAll('.tf-b')[2]));
        await page.waitForTimeout(800);
        assert.match(await page.textContent('#scrTfBadge'), /4H/);
        assert.ok(intervals.includes('4h'));
    }, browser);

    await run('screener offline: demo row and 20 analysed rows', async page => {
        await page.route('**/api/v3/**', r => r.abort());
        await page.goto(PAGE); await page.waitForTimeout(300);
        await page.evaluate(() => window.openTab('screener', document.getElementById('nav-screener')));
        await page.waitForTimeout(800);
        assert.equal((await page.$$('#scrBody tr')).length, 21);   // 20 монет + рядок «ДЕМО»
        assert.match(await page.textContent('#scrBody'), /ДЕМО-ДАНІ/);
    }, browser);

    await run('short but real kline history is not shown as demo data', async page => {
        await page.route('**/api/v3/**', async route => {
            const u = new URL(route.request().url());
            const body = u.pathname.endsWith('/klines') ? klines('BTCUSDT', 12) : u.searchParams.get('symbol') ? { priceChangePercent: '1', quoteVolume: '1e8' } : [];
            await route.fulfill({ status: 200, contentType: 'application/json', headers: { 'access-control-allow-origin': '*' }, body: JSON.stringify(body) });
        });
        await page.goto(PAGE); await page.waitForTimeout(1000);
        assert.equal(await page.evaluate(() => app.dataState), 'live');
        assert.equal(await page.evaluate(() => app.candles.length), 12);
    }, browser);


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
        await page.evaluate(() => window.openTab('live', document.getElementById('nav-live')));   // за замовчуванням відкриті «Графіки»
    }

    // --- вкладка «Графіки»: сітка міні-графіків з того самого потоку ---
    await run('charts: grid of mini charts sorted by workspace rule, favourites, workspaces, open in terminal', async page => {
        await liveSetup(page);
        await page.evaluate(() => window.openTab('charts', document.getElementById('nav-charts')));
        await page.waitForTimeout(300);
        const syms = () => page.$$eval('#chGrid .ch-card', cs => cs.map(c => c.dataset.sym));
        assert.equal((await syms()).length, 3);                                     // лише крипто (як у «Скринері»): без акції NVDA
        assert.equal(await page.locator('#chSpaces .ch-space:not(.ch-add)').count(), 3);
        assert.match(await page.textContent('#chCount'), /3 з 3 монет/);
        // сплеск обсягу: ETH має ×9 за останні 5 хв
        await page.selectOption('#chSort', 'spike');
        assert.equal((await syms())[0], 'ETHUSDT');
        assert.match(await page.textContent('#chGrid .ch-card[data-sym="ETHUSDT"] [data-m="spike"]'), /×9\.0/);
        await page.selectOption('#chSort', 'vol24');
        assert.deepEqual(await syms(), ['BTCUSDT', 'ETHUSDT', '1000PEPEUSDT']);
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
        assert.equal(await page.isVisible('#chFavOnly'), false);
        await page.click('#chMore summary');
        await page.check('#chFavOnly');
        assert.deepEqual(await syms(), ['1000PEPEUSDT']);
        await page.uncheck('#chFavOnly');
        // новий простір — копія поточного, зберігається між перезавантаженнями
        await page.click('#chSpaces [data-space-add]');                          // відкривається майстер простору
        assert.equal(await page.isVisible('#chWiz'), true);
        await page.click('#wzSave');
        assert.equal(await page.locator('#chSpaces .ch-space:not(.ch-add)').count(), 4);
        assert.equal(await page.inputValue('#chSort'), 'vol24');
        await page.fill('#chName', 'Мій набір'); await page.dispatchEvent('#chName', 'change');
        assert.match(await page.textContent('#chSpaces .ch-on'), /Мій набір/);
        const saved = await page.evaluate(() => JSON.parse(localStorage.getItem('okavo_scope_charts_v1')));
        assert.equal(saved.spaces.length, 4); assert.deepEqual(saved.favs, ['1000PEPEUSDT']);
        // компактний режим ховає метрики
        await page.check('#chCompact');
        assert.equal(await page.isVisible('#chGrid .ch-card .ch-stats'), false);
        // на телефоні сторінка не прокручується вбік
        assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1));
        // назва монети відкриває термінал
        await page.click('#chGrid .ch-card[data-sym="ETHUSDT"] [data-open]');
        assert.equal(await page.$eval('#view-terminal', e => e.classList.contains('hidden')), false);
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

    await run('charts on a phone: 4 cards by default, own limit for the phone, off-screen cards are not redrawn', async page => {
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
        assert.equal(await cards(), 4);                                         // телефон: 4 картки, хоча простір має 9
        assert.match(await page.textContent('#chCount'), /4 з 12 монет · телефон/);
        assert.equal(await page.inputValue('#chLimit'), '4');
        await page.click('#chMore summary');
        await page.selectOption('#chLimit', '9');
        assert.equal(await cards(), 9);
        assert.equal(await page.evaluate(() => localStorage.getItem('okavo_scope_charts_phone_limit')), '9');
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
        await page.click('#chTf [data-tf="4h"]');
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
        await page.evaluate(() => window.openTab('live', document.getElementById('nav-live')));
        assert.match(await page.textContent('#lvTitle'), /Bybit/);
        assert.match(await page.textContent('#lvDetail'), /Binance Futures не відповідає.*Bybit/);
        assert.equal(await page.locator('#lvBody tr[data-sym]').count(), 2);
        assert.match(await page.$eval('#lvBody tr[data-sym="BTCUSDT"]', tr => tr.textContent), /\+2\.00%/);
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

    await run('okx source: switching shows the OKX table with its own columns, filters and a note', async page => {
        await okxSetup(page);
        await page.click('#lvSource [data-src="okx"]'); await page.waitForTimeout(500);
        assert.equal(await page.locator('#lvBody tr[data-sym]').count(), 3);
        assert.match(await page.textContent('#lvHead'), /Відкр\. інтерес/);
        assert.match(await page.textContent('#lvHead'), /Стіна/);
        assert.doesNotMatch(await page.textContent('#lvHead'), /NATR/);
        const btc = await page.$eval('#lvBody tr[data-sym="BTCUSDT"]', tr => tr.textContent.replace(/\s+/g, ' '));
        assert.match(btc, /60,?000/); assert.match(btc, /-2\.50%/); assert.match(btc, /\$900/);       // найбільша стіна 900K
        assert.equal(await page.textContent('#lvStatus'), 'Наживо');
        assert.equal(await page.isDisabled('#lvMinNatr'), true);
        assert.match(await page.textContent('#lvNote'), /збирач на GitHub Actions/);
        await page.fill('#lvSearch', 'sol');
        assert.equal(await page.locator('#lvBody tr[data-sym]').count(), 1);
    }, browser);

    await run('okx source: min volume filter uses the 24h volume; Binance feed keeps running in the background', async page => {
        await okxSetup(page);
        await page.click('#lvSource [data-src="okx"]'); await page.waitForTimeout(400);
        await page.fill('#lvMinVol', '1500');                                   // 1500 млн $ → лишаються BTC і SOL
        assert.equal(await page.locator('#lvBody tr[data-sym]').count(), 2);
        assert.equal(await page.evaluate(() => typeof window.liveFeed.getRows), 'function');
        assert.ok((await page.evaluate(() => window.liveFeed.getRows().length)) > 0);
    }, browser);

    await run('okx source: an old snapshot is flagged as stale, a missing one shows the error, neither is shown as live', async page => {
        await okxSetup(page, { snap: okxSnap(40 * 60000) });
        await page.click('#lvSource [data-src="okx"]'); await page.waitForTimeout(500);
        assert.notEqual(await page.textContent('#lvStatus'), 'Наживо');
        assert.match(await page.textContent('#lvDetail'), /застаріли на 40 хв/);
    }, browser);

    await run('okx source: HTTP error from the data branch is reported', async page => {
        await okxSetup(page, { status: 404 });
        await page.click('#lvSource [data-src="okx"]'); await page.waitForTimeout(500);
        assert.match(await page.textContent('#lvDetail'), /HTTP 404/);
        assert.equal(await page.locator('#lvBody tr[data-sym]').count(), 0);
    }, browser);

    await run('okx source: nothing is requested from GitHub until OKX is selected, and switching back restores the Binance table', async page => {
        const hits = await okxSetup(page);
        await page.waitForTimeout(400);
        assert.equal(hits.n, 0);
        await page.click('#lvSource [data-src="okx"]'); await page.waitForTimeout(400);
        assert.equal(hits.n, 1);
        await page.click('#lvSource [data-src="binance"]'); await page.waitForTimeout(300);
        assert.match(await page.textContent('#lvHead'), /NATR/);
        assert.equal(await page.isDisabled('#lvMinNatr'), false);
        assert.equal(await page.locator('#lvBody tr[data-sym="ETHUSDT"]').count(), 1);
    }, browser);

    await run('charts grid is the start screen; terminal tools and secondary tabs are tucked away until needed', async page => {
        await page.addInitScript(() => { window.WebSocket = class { constructor() {} close() {} }; });
        await page.route('**/fapi/v1/**', r => r.abort());
        await page.route('**/api/v3/**', r => r.abort());
        await page.goto(PAGE); await page.waitForTimeout(400);
        assert.equal(await page.$eval('#view-charts', e => e.classList.contains('hidden')), false);
        assert.equal(await page.$eval('#view-live', e => e.classList.contains('hidden')), true);
        assert.match(await page.$eval('#nav-charts', b => b.className), /gold-btn/);
        assert.equal(await page.isVisible('#hdrTools'), false);                           // монета й таймфрейм терміналу — лише в терміналі
        assert.equal(await page.locator('header').getByText('VELES').count(), 0);
        assert.equal(await page.isVisible('#nav-dens'), false);                            // другорядні вкладки — у «Ще»
        await page.click('#navMoreBtn');
        assert.equal(await page.getAttribute('#navMoreBtn', 'aria-expanded'), 'true');
        await page.click('#nav-dens');
        assert.equal(await page.$eval('#view-dens', e => e.classList.contains('hidden')), false);
        assert.equal(await page.isVisible('#navMore'), false);                             // меню згортається після вибору
        assert.match(await page.textContent('#navMoreBtn'), /Плотності/);                  // а кнопка «Ще» показує, де ви
        await page.click('#nav-terminal');
        assert.equal(await page.isVisible('#hdrTools'), true);
        assert.match(await page.textContent('#navMoreBtn'), /Ще/);
        assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1));
    }, browser);

    await run('live tab renders metrics from feed data', async page => {
        await liveSetup(page);
        assert.equal(await page.$eval('#view-live', e => e.classList.contains('hidden')), false);
        assert.equal(await page.$eval('#view-terminal', e => e.classList.contains('hidden')), true);
        assert.equal((await page.$$('#lvBody tr[data-sym]')).length, 3);                 // без SOLUSDT_250101 і без акції NVDA
        assert.equal(await page.locator('#lvBody tr[data-sym="NVDAUSDT"]').count(), 0);
        assert.ok(String(await page.evaluate(() => window.__sockets[0].url)).includes('/market/stream?streams='));
        assert.equal(await page.textContent('#lvStatus'), 'Наживо');
        const eth = await page.$eval('#lvBody tr[data-sym="ETHUSDT"]', tr => tr.textContent.replace(/\s+/g, ' '));
        assert.match(eth, /×\d/);                                                       // сплеск обсягу порахований
        assert.match(eth, /\+1\.50%/);                                                  // 24г зміна з тікера
    }, browser);

    await run('live tab: header click sorts, filters narrow the list, settings persist', async page => {
        await liveSetup(page);
        await page.click('#lvHead th[data-k="spike"]');
        assert.equal(await page.$eval('#lvBody tr', tr => tr.dataset.sym), 'ETHUSDT');   // найбільший сплеск — зверху
        await page.fill('#lvSearch', 'eth');
        assert.equal((await page.$$('#lvBody tr[data-sym]')).length, 1);
        await page.reload(); await page.waitForTimeout(300);
        assert.equal(await page.inputValue('#lvSearch'), 'eth');                         // збереглося в localStorage
    }, browser);

    await run('live tab: clicking a row opens the terminal on that symbol (even futures-only)', async page => {
        await liveSetup(page);
        await page.click('#lvBody tr[data-sym="1000PEPEUSDT"]');
        assert.equal(await page.evaluate(() => app.sym), '1000PEPEUSDT');
        assert.equal(await page.inputValue('#coinSelect'), '1000PEPEUSDT');
        assert.equal(await page.$eval('#view-terminal', e => e.classList.contains('hidden')), false);
    }, browser);

    await run('live tab: kline websocket message updates the row', async page => {
        await liveSetup(page);
        const before = await page.$eval('#lvBody tr[data-sym="BTCUSDT"] td:nth-child(2)', e => e.textContent);
        await page.evaluate(() => {
            const k = Math.floor(Date.now() / 60000) * 60000;
            const data = { s: 'BTCUSDT', k: { t: k, o: '100', h: '260', l: '100', c: '250', v: '1', q: '5000' } };
            window.__sockets[0].onmessage({ data: JSON.stringify({ stream: 'btcusdt@kline_1m', data }) });
            window.liveFeed.tick();
        });
        const after = await page.$eval('#lvBody tr[data-sym="BTCUSDT"] td:nth-child(2)', e => e.textContent);
        assert.notEqual(before, after);
        assert.match(after, /250/);
    }, browser);


    await run('screener row opens a futures-first chart: source label, no invented order book', async page => {
        await liveSetup(page);
        await page.click('#lvBody tr[data-sym="1000PEPEUSDT"]');
        await page.waitForTimeout(800);
        assert.equal(await page.evaluate(() => app.dataSrc), 'Binance Futures');
        assert.equal(await page.textContent('#srcBadge'), 'Binance Futures');
        assert.match(await page.textContent('#asksList'), /стакан недоступний/);   // fapi-мок не віддає depth
        assert.doesNotMatch(await page.textContent('#bidsList'), /\d/);
        assert.doesNotMatch(await page.textContent('#bookLive'), /LIVE/);          // без стакана не пишемо LIVE
    }, browser);

    await run('futures depth uses a limit that the futures API accepts', async page => {
        const limits = [];
        await liveSetup(page);
        await page.route('**/fapi/v1/depth**', route => { limits.push(new URL(route.request().url()).searchParams.get('limit')); return route.fulfill({ status: 200, contentType: 'application/json', headers: { 'access-control-allow-origin': '*' }, body: '{"asks":[["101","1"]],"bids":[["99","1"]]}' }); });
        await page.click('#lvBody tr[data-sym="BTCUSDT"]');
        await page.waitForTimeout(800);
        assert.deepEqual([...new Set(limits)], ['20']);                                // 5/10/20/50/100/500/1000 — валідні
        assert.match(await page.textContent('#asksList'), /101/);
    }, browser);

    await run('live tab keeps showing why it cannot connect (HTTP 451)', async page => {
        await page.addInitScript(() => { window.WebSocket = class { close() {} }; });
        await page.route('**/fapi/v1/**', r => r.fulfill({ status: 451, body: '' }));
        await page.route('**/api/v3/**', r => r.abort());
        await page.goto(PAGE + '#live'); await page.waitForTimeout(800);
        const msg = await page.textContent('#lvDetail');
        assert.match(msg, /HTTP 451/);
        assert.match(msg, /VPN/);
        assert.equal(await page.$eval('#lvDetail', e => e.hidden), false);
        assert.match(await page.textContent('#lvBody'), /HTTP 451/);
    }, browser);


    await run('live tab: «Лише крипто» toggle restarts the feed, shows TradFi and is remembered', async page => {
        await liveSetup(page);
        assert.equal(await page.isChecked('#lvCryptoOnly'), true);
        await page.uncheck('#lvCryptoOnly');
        await page.waitForTimeout(600);
        await page.evaluate(() => {
            const ws = window.__sockets[window.__sockets.length - 1];
            ws.onopen();
            ws.onmessage({ data: JSON.stringify({ stream: '!markPrice@arr@1s', data: [] }) });
            window.liveFeed.tick();
        });
        assert.equal(await page.evaluate(() => window.__sockets.length), 2);                 // старий сокет закрито, відкрито новий
        assert.ok((await page.locator('#lvBody tr[data-sym="NVDAUSDT"]').count()) > 0);
        await page.reload(); await page.waitForTimeout(300);
        assert.equal(await page.isChecked('#lvCryptoOnly'), false);
    }, browser);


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
        await page.click('#navMoreBtn'); await page.click('#nav-dens');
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

    await run('density wall is drawn on the chart layer and a row click opens that symbol', async page => {
        await densSetup(page);
        assert.ok(await page.evaluate(() => window.densFeed.forSymbol('BTCUSDT').length) > 0);
        await page.click('#dsBody tr[data-sym="1000PEPEUSDT"]');
        assert.equal(await page.evaluate(() => app.sym), '1000PEPEUSDT');
        assert.equal(await page.evaluate(() => window.app.layers.dens), true);
        await page.evaluate(() => window.drawChart());       // шар не має кидати помилок (run() перевіряє pageerror)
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
        await page.click('#navMoreBtn'); await page.click('#nav-dens');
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
        await page.evaluate(() => window.densFeed.pollOnce());   // відкрита вкладка «Скринер»
        assert.equal(depthCalls, 0);
    }, browser);


    await run('tab is kept in the URL hash and a #dens link opens that tab', async page => {
        await page.route('**/api/v3/**', r => r.abort());
        await page.route('**/fapi/v1/**', r => r.abort());
        await page.goto(PAGE + '#dens'); await page.waitForTimeout(500);
        assert.equal(await page.$eval('#view-dens', e => e.classList.contains('hidden')), false);
        assert.equal(await page.$eval('#view-live', e => e.classList.contains('hidden')), true);
        await page.click('#nav-terminal');
        assert.match(await page.evaluate(() => location.hash), /#terminal/);
    }, browser);


    // --- вкладка «Формації»: пробій на останній закритій свічці BTC ---
    const nowMin = () => Math.floor(Date.now() / 60000) * 60000;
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
        await page.click('#navMoreBtn'); await page.click('#nav-form');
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
        await page.click('#navMoreBtn'); await page.click('#nav-form');
        assert.match(await page.$eval('#fmBody tr[data-sym="BTCUSDT"]', tr => tr.textContent), /✅ \+2\.0R/);
        assert.match(await page.textContent('#fmStats'), /Пробій рівня\s*1\s*·\s*100%\s*·\s*\+2\.0R/);
        await page.reload(); await page.waitForTimeout(400);
        assert.equal(await page.$eval('#view-form', e => e.classList.contains('hidden')), false);   // вкладка з URL-хешу
        assert.match(await page.$eval('#fmBody tr[data-sym="BTCUSDT"]', tr => tr.textContent), /✅/);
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
        await page.click('#navMoreBtn'); await page.click('#nav-form');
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
    async function tradeSetup(page, { session = fakeSession('aal2', VERIFIED), conns = [ACTIVE], fn, afterLogin = fakeSession('aal1', []), afterVerify = fakeSession('aal2', VERIFIED) } = {}) {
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
        await page.goto(PAGE + '#trade'); await page.waitForTimeout(700);
        return calls;
    }
    const acceptDialogs = (page, store) => page.on('dialog', d => { store.push(d.message()); d.accept(); });

    // --- вкладка «Бот»: серверний бот Scope; запити до Supabase підроблено, біржі не викликаються ---
    async function botRoutes(page, { row = null, trades = [] } = {}) {
        const saved = [];
        await page.route(`**/${SB_HOST}/rest/v1/bot_settings**`, r => r.fulfill({ status: 200, contentType: 'application/json', headers: CORS, body: JSON.stringify(row ? [row] : []) }));
        await page.route(`**/${SB_HOST}/rest/v1/bot_trades**`, r => r.fulfill({ status: 200, contentType: 'application/json', headers: CORS, body: JSON.stringify(trades) }));
        await page.route(`**/${SB_HOST}/rest/v1/rpc/bot_save`, r => {
            if (r.request().method() === 'OPTIONS') return r.fulfill({ status: 200, headers: CORS });
            saved.push(JSON.parse(r.request().postData() || '{}'));
            return r.fulfill({ status: 200, contentType: 'application/json', headers: CORS, body: 'null' });
        });
        return saved;
    }

    await run('bot tab: without a session it only points to sign-in', async page => {
        await tradeSetup(page, { session: null });
        await page.evaluate(() => window.openTab('bot', document.getElementById('nav-bot')));
        await page.waitForTimeout(300);
        assert.equal(await page.isVisible('#boMain'), false);
        assert.match(await page.textContent('#boGate'), /Увійдіть в акаунт Scope/);
        await page.click('#boGo');
        assert.equal(await page.$eval('#view-trade', e => e.classList.contains('hidden')), false);
    }, browser);

    await run('bot tab: shows settings and journal, enabling asks for confirmation and saves once via bot_save', async page => {
        const calls = await tradeSetup(page);
        const saved = await botRoutes(page, {
            row: { enabled: false, settings: { exchange: 'bybit', symbols: ['ETHUSDT'], deposit: 2000, riskPct: 1 }, last_run_at: null, last_note: null },
            trades: [{ symbol: 'ETHUSDT', side: 'long', status: 'closed', notional: 400, lev: 3, entry: 100, sl: 99, tp: 102, exit: 102, pnl: 8, reason: 'tp', created_at: '2026-12-16T10:00:00Z' }]
        });
        await page.evaluate(() => window.openTab('bot', document.getElementById('nav-bot')));
        await page.waitForFunction(() => !document.getElementById('boMain').hidden);
        assert.equal(await page.inputValue('#boSyms'), 'ETH');
        assert.equal(await page.inputValue('#bo_deposit'), '2000');
        assert.match(await page.textContent('#boRisk'), /20\.00 USDT/);
        assert.match(await page.textContent('#boTrades'), /тейк/);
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

    await run('server alerts: without a session only the sign-in hint is shown', async page => {
        await tradeSetup(page, { session: null });
        await page.evaluate(() => window.openTab('alerts', document.getElementById('nav-alerts')));
        await page.waitForTimeout(300);
        assert.equal(await page.isVisible('#saMain'), false);
        assert.match(await page.textContent('#saGate'), /Увійдіть в акаунт Scope/);
        assert.equal(await page.locator('#saType option').count(), 9);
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
        await page.click('#nav-charts');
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
        await page.fill('#smTp', '1');
        await page.click('#smLong');
        assert.match(await page.textContent('#smPos'), /LONG від/);
        for (let k = 0; k < 70 && !(await page.textContent('#smTrades')).includes('тейк'); k++) await page.click('#smStep10');
        assert.match(await page.textContent('#smTrades'), /тейк.*\+1\.00%/s);
        assert.match(await page.textContent('#smStats'), /Угод 1/);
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

    await run('exchange sources: each button reads only its own file, and switching stops polling the previous one', async page => {
        const hits = await okxSetup(page);
        for (const ex of ['bitget', 'gate', 'mexc']) {
            await page.click(`#lvSource [data-src="${ex}"]`); await page.waitForTimeout(350);
            assert.equal(hits.by[ex], 1, ex);
            assert.equal(await page.locator('#lvBody tr[data-sym]').count(), 3, ex);
            assert.match(await page.textContent('#lvTitle'), new RegExp(ex, 'i'));
            assert.equal(await page.textContent('#lvStatus'), 'Наживо');
            assert.equal(/UTC\+8/.test(await page.textContent('#lvNote')), ex === 'mexc', ex);      // попередження лише для MEXC
        }
        assert.equal(hits.by.okx, undefined);                                   // OKX не чіпали
        await page.waitForTimeout(200);
        assert.deepEqual(Object.keys(hits.by).sort(), ['bitget', 'gate', 'mexc']);
        assert.equal(await page.getAttribute('#lvSource [data-src="mexc"]', 'aria-pressed'), 'true');
        assert.equal(await page.getAttribute('#lvSource [data-src="gate"]', 'aria-pressed'), 'false');
    }, browser);

    await run('exchange sources: the chosen source is remembered after reload', async page => {
        await okxSetup(page);
        await page.click('#lvSource [data-src="gate"]'); await page.waitForTimeout(300);
        await page.reload(); await page.waitForTimeout(600);
        await page.evaluate(() => window.openTab('live', document.getElementById('nav-live')));
        assert.match(await page.textContent('#lvTitle'), /Gate/);
        assert.equal(await page.locator('#lvBody tr[data-sym]').count(), 3);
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

    await run('actions: markup handlers work without inline scripts; injected inline handlers and non-whitelisted calls do nothing', async page => {
        await page.route('**/api/v3/**', r => r.abort());
        await page.goto(PAGE); await page.waitForTimeout(400);
        await page.click('#navMoreBtn'); await page.click('#nav-cmp');                         // data-onclick="window.openTab('cmp',this)"
        assert.equal(await page.$eval('#view-cmp', e => e.classList.contains('hidden')), false);
        assert.deepEqual(await page.evaluate(() => window.Actions.ALLOWED.filter(n => typeof window[n] !== 'function')), []);   // кожна дозволена дія існує
        page.removeAllListeners('console');                                                      // нижче порушення CSP очікувані
        const res = await page.evaluate(() => new Promise(resolve => {
            const violations = [];
            document.addEventListener('securitypolicyviolation', e => violations.push(e.violatedDirective));
            window.__pwn = 0; const origOpen = window.open; window.open = () => { window.__pwn++; };
            const injected = document.createElement('div');
            injected.innerHTML = '<button id="inj1" onclick="window.__pwn++">x</button><button id="inj2" data-onclick="window.open(\'https://evil.example\')">y</button><button id="inj3" data-onclick="window.eval(\'window.__pwn++\')">z</button>';
            document.body.appendChild(injected);
            document.getElementById('inj1').click(); document.getElementById('inj2').click(); document.getElementById('inj3').click();
            setTimeout(() => { window.open = origOpen; resolve({ pwn: window.__pwn, violations }); }, 300);
        }));
        assert.equal(res.pwn, 0);
        assert.ok(res.violations.some(v => /script-src/.test(v)));                                // inline onclick заблоковано політикою
    }, browser);

    // --- правила підсвітки колонок ---
    const savedLive = page => page.evaluate(() => JSON.parse(localStorage.getItem('cs_live_v1') || 'null'));
    const addRuleUi = async (page, col, op, val) => {
        await page.selectOption('#lvRuleCol', col); await page.selectOption('#lvRuleOp', op);
        await page.fill('#lvRuleVal', String(val)); await page.click('#lvRuleAdd');
    };

    await run('highlight rules: defaults are shown, a new rule highlights its column, converts units and is saved', async page => {
        await liveSetup(page);
        assert.equal(await page.locator('#lvRuleList [data-rm]').count(), 2);                        // NATR і сплеск за замовчуванням
        assert.match(await page.textContent('#lvRuleList'), /NATR 5m ≥ 2 %/);
        assert.equal(await page.locator('#lvBody tr[data-sym="BTCUSDT"] td:nth-child(3) .lv-hot').count(), 0);
        await addRuleUi(page, 'chg24', '>=', 1);                                                     // у всіх монет 24г = +1.5%
        assert.equal(await page.locator('#lvBody tr[data-sym="BTCUSDT"] td:nth-child(3) .lv-hot').count(), 1);
        await addRuleUi(page, 'vol24', '>=', 5);                                                     // 5 млн $ → 5e6
        await addRuleUi(page, 'funding', '<=', -0.05);                                               // −0.05% → −0.0005
        const rules = (await savedLive(page)).rules;
        assert.deepEqual(rules.slice(2), [{ key: 'chg24', op: '>=', value: 1 }, { key: 'vol24', op: '>=', value: 5e6 }, { key: 'funding', op: '<=', value: -0.0005 }]);
        assert.match(await page.textContent('#lvRuleList'), /Фандинг ≤ -0\.05 %/);
        await page.reload(); await page.waitForTimeout(600);
        assert.equal(await page.locator('#lvRuleList [data-rm]').count(), 5);                        // правила пережили перезавантаження
    }, browser);

    await run('highlight rules: removing a rule removes the highlight; removing all leaves a message', async page => {
        await liveSetup(page);
        await addRuleUi(page, 'chg24', '>=', 1);
        assert.equal(await page.locator('#lvBody .lv-hot').count() > 0, true);
        for (let i = 0; i < 3; i++) await page.click('#lvRuleList [data-rm]');
        assert.equal(await page.locator('#lvRuleList [data-rm]').count(), 0);
        assert.equal(await page.locator('#lvBody .lv-hot').count(), 0);
        assert.match(await page.textContent('#lvRuleList'), /Правил підсвітки немає/);
        assert.deepEqual((await savedLive(page)).rules, []);
    }, browser);

    await run('highlight rules: empty input and duplicates add nothing', async page => {
        await liveSetup(page);
        await page.selectOption('#lvRuleCol', 'chg24'); await page.click('#lvRuleAdd');             // порожнє значення
        assert.equal(await page.locator('#lvRuleList [data-rm]').count(), 2);
        await addRuleUi(page, 'natr5', '>=', 2);                                                     // вже є за замовчуванням
        assert.equal(await page.locator('#lvRuleList [data-rm]').count(), 2);
    }, browser);

    await run('highlight rules: the column list and the chips follow the source (no NATR for exchange snapshots)', async page => {
        await okxSetup(page);
        assert.ok(await page.locator('#lvRuleCol option[value="natr5"]').count() > 0);
        await page.click('#lvSource [data-src="okx"]'); await page.waitForTimeout(400);
        assert.equal(await page.locator('#lvRuleCol option[value="natr5"]').count(), 0);
        assert.equal(await page.locator('#lvRuleCol option[value="oi"]').count(), 1);
        assert.match(await page.textContent('#lvRuleList'), /Правил підсвітки немає/);               // правила NATR/сплеску тут не діють
        await addRuleUi(page, 'oi', '>=', 1000);                                                     // ≥ 1000 млн $: BTC (1.8 млрд)
        assert.equal(await page.locator('#lvBody tr[data-sym="BTCUSDT"] .lv-hot').count(), 1);
        assert.equal(await page.locator('#lvBody tr[data-sym="SOLUSDT"] .lv-hot').count(), 0);
        await page.click('#lvSource [data-src="binance"]'); await page.waitForTimeout(300);
        assert.match(await page.textContent('#lvRuleList'), /NATR 5m/);                              // збережені правила повернулись
    }, browser);

    // --- гарячі клавіші терміналу ---
    const termSetup = async page => {
        await mockBinance(page);
        await page.route('**/fapi/v1/**', r => r.abort());
        await page.addInitScript(() => { window.WebSocket = class { close() {} }; });
        await page.goto(PAGE + '#terminal'); await page.waitForTimeout(900);
    };

    await run('hotkeys: Space/ArrowDown and ArrowUp walk through the coin list, Alt+digit picks a timeframe, Shift+D toggles densities', async page => {
        await termSetup(page);
        await page.evaluate(() => document.activeElement && document.activeElement.blur());
        const opts = await page.$$eval('#coinSelect option', o => o.map(x => x.value));
        assert.ok(opts.length >= 3);
        const cur = () => page.evaluate(() => app.sym);
        const start = await cur();
        const i0 = opts.indexOf(start);
        await page.keyboard.press('Space');
        assert.equal(await cur(), opts[(i0 + 1) % opts.length]);
        assert.equal(await page.inputValue('#coinSelect'), opts[(i0 + 1) % opts.length]);
        await page.keyboard.press('ArrowUp');
        assert.equal(await cur(), start);
        await page.keyboard.press('ArrowUp');
        assert.equal(await cur(), opts[(i0 - 1 + opts.length) % opts.length]);                 // по колу
        await page.keyboard.press('Alt+Digit3');
        assert.equal(await page.evaluate(() => app.tf), '4h');
        assert.match(await page.$eval('.tf-b:nth-of-type(3)', b => b.className), /gold-btn/);
        await page.keyboard.press('Alt+Digit6');
        assert.equal(await page.evaluate(() => app.tf), '1M');
        const dens = await page.evaluate(() => app.layers.dens);
        await page.keyboard.press('Shift+KeyD');
        assert.equal(await page.evaluate(() => app.layers.dens), !dens);
    }, browser);

    await run('hotkeys: nothing happens outside the terminal, while typing, or with Ctrl; Space on a focused button just presses it', async page => {
        await termSetup(page);
        await page.evaluate(() => document.activeElement && document.activeElement.blur());
        const sym0 = await page.evaluate(() => app.sym);
        await page.keyboard.press('Control+ArrowDown');
        assert.equal(await page.evaluate(() => app.sym), sym0);
        await page.focus('.tf-b:nth-of-type(4)');                                               // 1D
        await page.keyboard.press('Space');
        assert.equal(await page.evaluate(() => app.tf), '1d');                                 // кнопка натиснулась…
        assert.equal(await page.evaluate(() => app.sym), sym0);                                // …а монета не змінилась
        await page.evaluate(() => window.openTab('live', document.getElementById('nav-live')));
        await page.evaluate(() => document.activeElement && document.activeElement.blur());
        await page.keyboard.press('ArrowDown'); await page.keyboard.press('Alt+Digit2');
        assert.equal(await page.evaluate(() => [app.sym, app.tf].join()), sym0 + ',1d');         // термінал закритий — клавіші ігноруються
    }, browser);

    // --- вкладка «Сигнали»: рядки скринера підміняємо вручну, щоб керувати переходами умов ---
    const sigSetup = async (page, { permission = 'granted' } = {}) => {
        await page.addInitScript(perm => {
            window.__notes = [];
            window.Notification = class { constructor(title, o) { window.__notes.push([title, o && o.body]); } static get permission() { return perm; } static requestPermission() { return Promise.resolve(perm); } };
        }, permission);
        await liveSetup(page);
        await page.evaluate(() => {
            window.__rows = [];
            window.liveFeed.getRows = () => window.__rows;
            window.openTab('sig', document.getElementById('nav-sig'));
        });
    };
    const setRows = (page, rows) => page.evaluate(r => { window.__rows = r; window.__signalsTick(); }, rows);
    const sigAdd = async (page, { col = 'chg5', op = '>=', val, sym = '' }) => {
        await page.selectOption('#sgCol', col); await page.selectOption('#sgOp', op);
        await page.fill('#sgVal', String(val)); await page.fill('#sgSym', sym);
        await page.click('#sgAdd');
    };
    const row = (symbol, chg5) => ({ symbol, chg5 });

    await run('signals: a rule fires when its condition turns true (not before, not while it holds), logs and notifies once', async page => {
        await sigSetup(page);
        await sigAdd(page, { val: 1, sym: 'btc' });
        assert.match(await page.textContent('#sgRules'), /BTC: 5хв ≥ 1 %/);
        await page.check('#sgNotify');
        await setRows(page, [row('BTCUSDT', 0.5), row('ETHUSDT', 9)]);                               // заряджання; ETH не підпадає (правило лише для BTC)
        assert.match(await page.textContent('#sgLog'), /Сигналів ще не було/);
        await setRows(page, [row('BTCUSDT', 1.5)]);
        assert.match(await page.textContent('#sgLog'), /BTC/);
        assert.match(await page.textContent('#sgLog'), /5хв 1\.5 %/);
        assert.equal(await page.evaluate(() => window.__notes.length), 1);
        assert.match(await page.evaluate(() => window.__notes[0][1]), /умова: ≥ 1/);
        await setRows(page, [row('BTCUSDT', 2)]);                                                      // умова тримається — тиша
        assert.equal(await page.evaluate(() => window.__notes.length), 1);
        assert.equal(await page.locator('#sgLog tr').count(), 1);
    }, browser);

    await run('signals: adding a rule that is already true for the current coins gives no burst', async page => {
        await sigSetup(page);
        await page.evaluate(() => { window.__rows = [{ symbol: 'BTCUSDT', chg5: 5 }, { symbol: 'ETHUSDT', chg5: 6 }]; });
        await sigAdd(page, { val: 1 });
        await page.evaluate(() => { window.__signalsTick(); window.__signalsTick(); });
        assert.match(await page.textContent('#sgLog'), /Сигналів ще не було/);
    }, browser);

    await run('signals: many events in one tick give three notifications plus one summary', async page => {
        await sigSetup(page);
        await sigAdd(page, { val: 1 });
        await page.check('#sgNotify');
        const syms = ['AAAUSDT', 'BBBUSDT', 'CCCUSDT', 'DDDUSDT', 'EEEUSDT'];
        await setRows(page, syms.map(s => row(s, 0)));
        await setRows(page, syms.map(s => row(s, 3)));
        assert.equal(await page.locator('#sgLog tr').count(), 5);
        const notes = await page.evaluate(() => window.__notes);
        assert.equal(notes.length, 4);
        assert.match(notes[3][1], /Ще 2 сигнали/);
        assert.deepEqual(await page.evaluate(() => [1, 2, 4, 5, 11, 12, 14, 21, 22, 25].map(window.__signalsPlural)),
            ['сигнал', 'сигнали', 'сигнали', 'сигналів', 'сигналів', 'сигналів', 'сигналів', 'сигнал', 'сигнали', 'сигналів']);
    }, browser);

    await run('signals: rules, log and switches survive a reload; removing a rule and clearing the log are saved', async page => {
        await sigSetup(page);
        await sigAdd(page, { col: 'spike', val: 3 });
        await sigAdd(page, { col: 'funding', op: '<=', val: -0.05, sym: 'SOLUSDT' });
        const saved = await page.evaluate(() => JSON.parse(localStorage.getItem('cs_signals_v1')));
        assert.deepEqual(saved.rules.map(r => [r.key, r.op, r.value, r.symbol]), [['spike', '>=', 3, ''], ['funding', '<=', -0.0005, 'SOLUSDT']]);
        await page.uncheck('#sgSound');
        await page.reload(); await page.waitForTimeout(500);
        await page.evaluate(() => window.openTab('sig', document.getElementById('nav-sig')));
        assert.equal(await page.locator('#sgRules [data-rm]').count(), 2);
        assert.equal(await page.isChecked('#sgSound'), false);
        await page.click('#sgRules [data-rm]');
        assert.equal(await page.locator('#sgRules [data-rm]').count(), 1);
        assert.equal((await page.evaluate(() => JSON.parse(localStorage.getItem('cs_signals_v1')))).rules.length, 1);
    }, browser);

    await run('signals: empty value, a duplicate and a broken coin add nothing; blocked notifications are explained', async page => {
        await sigSetup(page, { permission: 'denied' });
        await page.selectOption('#sgCol', 'chg5'); await page.click('#sgAdd');
        assert.equal(await page.locator('#sgRules [data-rm]').count(), 0);
        await sigAdd(page, { val: 1 });
        await sigAdd(page, { val: 1 });
        assert.equal(await page.locator('#sgRules [data-rm]').count(), 1);
        assert.match(await page.textContent('#sgMsg'), /вже є/);
        await sigAdd(page, { val: 2, sym: '!!' });
        assert.equal(await page.locator('#sgRules [data-rm]').count(), 1);                        // не стає правилом «будь-яка монета»
        assert.match(await page.textContent('#sgMsg'), /Невірна назва монети/);
        await page.click('#sgNotify'); await page.waitForTimeout(100);
        assert.equal(await page.isChecked('#sgNotify'), false);                                    // дозволу немає — перемикач сам повертається
        assert.match(await page.textContent('#sgPerm'), /заблоковано/);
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

    await run('live exchange: OKX is read directly (no snapshot request), shown as live with its own note', async page => {
        const hits = await liveExSetup(page);
        await page.click('#lvSource [data-src="okx"]'); await page.waitForTimeout(600);
        assert.equal(await page.locator('#lvBody tr[data-sym]').count(), 2);
        assert.match(await page.$eval('#lvBody tr[data-sym="BTCUSDT"]', tr => tr.textContent.replace(/\s+/g, ' ')), /60,?000.*\+5\.26%/);
        assert.equal(await page.textContent('#lvStatus'), 'Наживо');
        assert.match(await page.textContent('#lvNote'), /напряму з публічного API біржі/);
        assert.equal(hits.live.okx, 1);
        assert.equal(hits.by.okx, undefined);                                              // файл збирача не запитували
        assert.equal(await page.isDisabled('#lvMinNatr'), true);
    }, browser);

    await run('live exchange: Bitget and Gate are read directly too; MEXC never gets a direct request (no CORS)', async page => {
        const hits = await liveExSetup(page);
        await page.click('#lvSource [data-src="bitget"]'); await page.waitForTimeout(500);
        assert.match(await page.$eval('#lvBody tr[data-sym="BTCUSDT"]', tr => tr.textContent.replace(/\s+/g, ' ')), /61,?000/);
        await page.click('#lvSource [data-src="gate"]'); await page.waitForTimeout(500);
        assert.match(await page.$eval('#lvBody tr[data-sym="BTCUSDT"]', tr => tr.textContent.replace(/\s+/g, ' ')), /60,?500/);
        await page.click('#lvSource [data-src="mexc"]'); await page.waitForTimeout(500);
        assert.equal(hits.live.mexc, 0);
        assert.equal(hits.by.mexc, 1);                                                      // лише знімок
        assert.match(await page.textContent('#lvNote'), /зі знімка/);
        assert.equal(hits.by.bitget, undefined); assert.equal(hits.by.gate, undefined);
    }, browser);

    await run('live exchange: when the direct read fails the snapshot is shown and the reason is named', async page => {
        await okxSetup(page, { snap: okxSnap(5 * 3600000) });                              // знімок старий, 5 год
        await page.route('**/www.okx.com/**', r => r.fulfill({ status: 403, body: 'blocked' }));
        await page.click('#lvSource [data-src="okx"]'); await page.waitForTimeout(600);
        assert.notEqual(await page.textContent('#lvStatus'), 'Наживо');
        const detail = await page.textContent('#lvDetail');
        assert.match(detail, /застаріли на 5 год/);
        assert.match(detail, /Пряме читання API біржі не вдалось \(HTTP 403\)/);
        assert.equal(await page.locator('#lvBody tr[data-sym]').count(), 3);                // рядки зі знімка все одно показано
        assert.match(await page.textContent('#lvNote'), /зі знімка/);
    }, browser);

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

    await run('TradingView script is not loaded with the page, only on demand', async page => {
        const asked = [];
        page.on('request', r => { if (r.url().includes('tradingview.com')) asked.push(r.url()); });
        await page.route('**/s3.tradingview.com/**', r => r.abort());
        await page.route('**/api/v3/**', r => r.abort());
        await page.route('**/fapi/v1/**', r => r.abort());
        await page.goto(PAGE); await page.waitForTimeout(600);
        assert.equal(asked.length, 0);
        await page.evaluate(() => window.switchChartEngine('tv')); await page.waitForTimeout(300);
        assert.ok(asked.length >= 1);
    }, browser);

    // «Скачати .html» -> автономний файл має відкриватись без помилок (потрібен http, не file://)
    const server = http.createServer((req, res) => {
        const f = path.join(__dirname, '..', req.url === '/' ? 'index.html' : req.url.split('?')[0]);
        fs.readFile(f, (err, data) => { if (err) { res.writeHead(404); res.end(); } else { res.writeHead(200); res.end(data); } });
    }).listen(0);
    const port = server.address().port;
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

    await run('download bundles a working standalone html', async page => {
        await page.route('**/api/v3/**', r => r.abort());
        await page.goto('http://127.0.0.1:' + port + '/'); await page.waitForTimeout(500);
        const [dl] = await Promise.all([page.waitForEvent('download'), page.evaluate(() => window.downloadAppFile())]);
        const out = path.join(require('node:os').tmpdir(), 'cs_bundle_test.html');
        await dl.saveAs(out);
        assert.equal(fs.readFileSync(out, 'utf8').split('<script')[0].includes('Content-Security-Policy'), false);     // data:-скрипт бібліотеки несумісний із політикою
        const bundle = await browser.newPage();
        const errs = [];
        bundle.on('pageerror', e => errs.push(e.message));
        await bundle.route('**/api/v3/**', r => r.abort());
        await bundle.goto('file://' + out); await bundle.waitForTimeout(1200);
        assert.deepEqual(errs, []);
        assert.ok(await bundle.evaluate(() => app.candles.length) > 0);
        const srcs = await bundle.evaluate(() => [...document.querySelectorAll('script[src]')].map(s => s.src.slice(0, 5)));
        assert.deepEqual(srcs, ['data:']);                                   // лише вбудована бібліотека входу; зовнішніх скриптів немає
        assert.equal(await bundle.evaluate(() => typeof window.supabase.createClient), 'function');
        await bundle.close();
        fs.unlinkSync(out);
    }, browser);
    server.close();

    await browser.close();
})();
