// «Розбір ШІ»: пояснює графік монети або знайдену формацію простими словами (функція сервера ai, безкоштовний ключ Gemini власника).
// До ШІ йдуть лише публічні свічки й рівні формації. Відповідь — лише текст: ні бот, ні торгова панель її не використовують.
(function () {
    'use strict';

    const $ = id => document.getElementById(id);
    const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, ch => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]));
    const BARS = 100, HTTP_MS = 10000, AI_MS = 80000;
    const VERDICT = { for: ['за', 'lv-up'], against: ['проти', 'lv-dn'], wait: ['неясно, краще чекати', 'lv-mu'] };
    const BIAS = { for: 'перевага вгору', against: 'перевага вниз', wait: 'неясно, краще чекати' };
    const ERR = { unauthorized: 'увійдіть в акаунт Scope', mfa: 'підтвердіть 2FA у вкладці «Торгівля»', key: 'Google не приймає ключ — внесіть інший', quota: 'безкоштовний ліміт Gemini вичерпано, спробуйте пізніше',
        busy: 'Gemini зараз перевантажений, спробуйте за кілька хвилин', day: 'ліміт на сьогодні — 40 розборів', fast: 'зачекайте кілька секунд', 'no key': 'немає ключа' };
    const st = { ask: null, hint: null, busy: false, msg: '', bad: false, out: null, gen: 0 };

    const db = () => (window.scopeAuth && window.scopeAuth.client ? window.scopeAuth.client() : null);

    function draw() {
        const a = st.ask, s = a && a.signal, o = st.out;
        $('aiTitle').textContent = a ? `Розбір ШІ: ${a.symbol.replace(/USDT$/, '')} · ${a.tf}` : 'Розбір ШІ';
        $('aiWhat').textContent = s ? `${a.name}, ${s.side === 'long' ? 'LONG' : 'SHORT'}: вхід ${window.fmt(s.entry)}, стоп ${window.fmt(s.stop)}, тейк ${window.fmt(s.take)}.` : `Останні ${BARS} свічок.`;
        $('aiMsg').textContent = st.msg; $('aiMsg').classList.toggle('lv-warn', st.bad);
        $('aiKeyBox').hidden = st.hint === null; $('aiKeyBox').open = st.hint === '' || $('aiKeyBox').open;
        $('aiKeyHint').textContent = st.hint ? `Ключ …${st.hint} збережено на сервері.` : ''; $('aiKeyDel').hidden = !st.hint;
        $('aiGo').disabled = st.busy || !st.hint; $('aiGo').textContent = st.busy ? 'ШІ думає…' : o ? 'Розібрати ще раз' : 'Розібрати'; $('aiKeySave').disabled = st.busy;
        const list = (name, l) => (l.length ? `<h4>${name}</h4><ul>${l.map(x => `<li>${esc(x)}</li>`).join('')}</ul>` : '');
        $('aiOut').innerHTML = !o ? '' : `<p class="ai-v"><span class="lv-mu">${s ? 'Ця угода:' : 'Картина:'}</span> <b class="${VERDICT[o.verdict][1]}">${s ? VERDICT[o.verdict][0] : BIAS[o.verdict]}</b></p><p>${esc(o.summary)}</p>${o.trend ? `<p>${esc(o.trend)}</p>` : ''}${list('Рівні', o.levels)}${list('Ризики', o.risks)}`;
    }

    async function readKey() {
        const c = db(), gen = st.gen;
        try {
            const a = window.scopeAuth ? await window.scopeAuth.status() : null;
            if (gen !== st.gen) return;
            if (!c || !a || !a.signedIn || !a.aal2) { Object.assign(st, { hint: null, msg: 'Увійдіть в акаунт Scope і підтвердіть 2FA у вкладці «Торгівля».', bad: true }); draw(); return; }
            const r = await c.from('ai_keys').select('key_hint').limit(1);
            if (gen !== st.gen) return;
            if (r.error) throw new Error(r.error.message);
            st.hint = r.data[0] ? r.data[0].key_hint : '';
        } catch (e) { if (gen !== st.gen) return; Object.assign(st, { msg: 'Не прочитано: ' + (e.message || e), bad: true }); }
        draw();
    }

    async function candles(symbol, tf) {
        const K = window.ChartsCore, first = window.liveFeed && window.liveFeed.source && window.liveFeed.source() === 'bybit' ? 'bybit' : 'binance';
        for (const src of [first, first === 'bybit' ? 'binance' : 'bybit']) {
            try {
                const r = await fetch(K.klineUrl(src, symbol, tf, BARS), { signal: AbortSignal.timeout(HTTP_MS) }), j = await r.json();
                const list = src === 'bybit' ? ((j.result && j.result.list) || []).slice().reverse() : j;
                if (r.ok && Array.isArray(list) && list.length >= 30) return list.map(k => k.slice(0, 6).map(Number));
            } catch (e) { /* ця біржа не відповіла — пробуємо другу; якщо обидві, помилка нижче */ }
        }
        throw new Error('біржі не віддали свічки');
    }

    async function run() {
        if (st.busy) return;
        const c = db(), a = st.ask, gen = st.gen;
        Object.assign(st, { busy: true, msg: '', bad: false, out: null }); draw();
        try {
            const body = { symbol: a.symbol, tf: a.tf, candles: await candles(a.symbol, a.tf), signal: a.signal || undefined, lang: window.scopeLang ? window.scopeLang.get() : 'uk' };
            const late = new Promise((_, no) => setTimeout(() => no(new Error('сервер не відповів вчасно')), AI_MS));
            const r = await Promise.race([c.functions.invoke('ai', { body }), late]);
            if (r.error) { let code = ''; try { code = (await r.error.context.json()).error; } catch (e) { /* тіла немає — покажемо загальний текст */ } throw new Error(ERR[code] || 'сервер не відповів'); }
            if (gen === st.gen) st.out = r.data;
        } catch (e) { if (gen === st.gen) Object.assign(st, { msg: 'Розбір не вдався: ' + (e.message || e) + '.', bad: true }); }
        st.busy = false; draw();
    }

    async function rpc(fn, args, ok) {
        if (st.busy) return;
        st.busy = true; draw();
        const r = await db().rpc(fn, args).then(x => x, e => ({ error: e }));
        st.busy = false;
        Object.assign(st, r.error ? { msg: /invalid key/.test(r.error.message) ? 'Це не схоже на ключ Gemini.' : 'Не збережено: ' + r.error.message, bad: true } : { msg: ok, bad: false });
        await readKey();
    }

    // ask: { symbol, tf, signal?: { type, side, entry, stop, take }, name? }
    function open(ask) {
        st.gen++; Object.assign(st, { ask, hint: null, msg: '', bad: false, out: null });
        draw(); if (!$('aiDlg').open) $('aiDlg').showModal();
        readKey();
    }

    window.scopeAi = { open, can: tf => /^\d+[mhdwM]$/.test(tf) };
    window.addEventListener('DOMContentLoaded', () => {
        if (!$('aiDlg')) return;
        $('aiClose').addEventListener('click', () => $('aiDlg').close());
        $('aiDlg').addEventListener('close', () => { st.gen++; });
        $('aiGo').addEventListener('click', run);
        $('aiKeyForm').addEventListener('submit', e => {
            e.preventDefault();
            const key = $('aiKey').value.trim(); $('aiKey').value = '';          // поле очищаємо одразу
            if (key) rpc('ai_key_save', { p_key: key }, 'Ключ збережено. Натисніть «Розібрати».');
        });
        $('aiKeyDel').addEventListener('click', () => { if (confirm('Видалити ключ Gemini із сервера?')) rpc('ai_key_delete', {}, 'Ключ видалено.'); });
    });
})();
