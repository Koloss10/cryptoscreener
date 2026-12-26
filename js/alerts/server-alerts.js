// Серверні алерти 24/7 у вкладці «Алерти»: правила (alert_rules), підключення Telegram і останні спрацювання.
// Читає свої рядки (RLS), змінює лише через RPC alert_* (supabase/migrations/20261216220000_alerts.sql).
// Перевіряє правила функція alerts на сервері; ця сторінка лише керує ними. Токен Telegram сторінка відправляє один раз і більше не бачить.
(function () {
    'use strict';

    const R = window.AlertRules;
    const $ = id => document.getElementById(id);
    const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, ch => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]));
    const state = { auth: null, rules: [], events: [], tg: null, edit: null, busy: false, msg: '', lastEvent: null, timer: null };
    const voiceOn = () => !!(window.scopeVoice && window.scopeVoice.enabled());
    const sb = () => window.scopeAuth && window.scopeAuth.client && window.scopeAuth.client();
    const PERIOD = { '5m': '5 хв', '15m': '15 хв', '1h': '1 год', '24h': '24 год' };
    const DIR = { up: ' вгору', down: ' вниз', any: '' };
    const coin = s => String(s).replace(/USDT$/, '');
    const num = id => { const v = parseFloat($(id).value); return Number.isFinite(v) ? v : undefined; };

    function parseSyms(text) {
        return text.split(/[\s,;]+/).map(x => x.trim().toUpperCase()).filter(Boolean).map(x => (/USDT$/.test(x) ? x : x + 'USDT'));
    }

    // Час точки лінії: поле datetime-local (місцевий час) ↔ мс
    const toLocal = ms => new Date(ms - new Date(ms).getTimezoneOffset() * 60000).toISOString().slice(0, 19);
    const time = id => { const v = new Date($(id).value).getTime(); return Number.isFinite(v) ? v : undefined; };

    // Форма → правило у форматі сервера (normalizeRule обрізає до безпечних меж так само, як функція alerts)
    function readForm() {
        const type = $('saType').value;
        return {
            name: $('saName').value, type, telegram: $('saTg').checked, cooldownMin: num('saCool'),
            params: { price: num('sa_price'), pct: num('sa_pct'), period: $('sa_period').value, dir: $('sa_dir').value, mult: num('sa_mult'),
                natr: num('sa_natr'), usd: num('sa_usd'), dist: num('sa_dist'), max: num('sa_max'), rate: num('sa_rate'),
                form: $('sa_form').value, style: $('sa_style').value, side: $('sa_side').value,
                t1: time('sa_t1'), p1: num('sa_p1'), t2: time('sa_t2'), p2: num('sa_p2') },
            scope: { mode: $('saMode').value, symbols: parseSyms($('saSyms').value) }
        };
    }

    function fillForm(row) {
        const p = (row && row.params) || {}, sc = (row && row.scope) || {};
        $('saName').value = row ? row.name : '';
        $('saType').value = row ? row.type : 'price_change';
        for (const k of ['price', 'pct', 'mult', 'natr', 'usd', 'dist', 'max', 'rate', 'p1', 'p2']) if (p[k] !== undefined && p[k] !== null) $('sa_' + k).value = p[k];
        for (const k of ['t1', 't2']) $('sa_' + k).value = p[k] ? toLocal(p[k]) : '';
        if (p.period) $('sa_period').value = p.period;
        $('sa_dir').value = p.dir || 'any';
        $('sa_form').value = p.form || 'any'; $('sa_style').value = p.style || 'long'; $('sa_side').value = p.side || 'any';
        $('saMode').value = sc.mode || 'list';
        $('saSyms').value = (sc.symbols || []).map(coin).join(', ');
        $('saCool').value = row ? row.cooldown_min : 15;
        $('saTg').checked = row ? row.telegram !== false : true;
        syncFields();
    }

    // Показує лише поля обраної умови; для лістингу монети не потрібні, для перетинів — одна монета
    function syncFields() {
        const t = $('saType').value;
        document.querySelectorAll('#saForm [data-for]').forEach(l => { l.hidden = !l.dataset.for.split(' ').includes(t); });
        document.querySelectorAll('#saForm [data-scope]').forEach(l => { l.hidden = t === 'listing'; });
        document.querySelector('[data-form-note]').hidden = t !== 'formation';
        $('sa_period').querySelector('option[value="24h"]').disabled = t === 'oi_change';
        if (t === 'oi_change' && $('sa_period').value === '24h') $('sa_period').value = '1h';
        if (R.ONE_SHOT.has(t)) $('saMode').value = 'list';
        $('saMode').disabled = R.ONE_SHOT.has(t);
    }

    const linePrice = p => { const v = R.lineAt(p, Date.now()); return v > 0 ? Number(v.toPrecision(6)) : '—'; };
    function describe(r) {
        const p = r.params || {};
        switch (r.type) {
            case 'price_cross': return `ціна перетне ${p.price}${DIR[p.dir] || ''} (один раз)`;
            case 'trend_cross': return `ціна перетне трендову лінію${DIR[p.dir] || ''} (один раз); зараз лінія ≈ ${linePrice(p)}`;
            case 'price_change': return `зміна ≥ ${p.pct}%${DIR[p.dir] || ''} за ${PERIOD[p.period] || p.period}`;
            case 'volume_spike': return `обсяг ≥ ×${p.mult} до середнього`;
            case 'natr': return `NATR 5m ≥ ${p.natr}%`;
            case 'density': return `плотність ≥ $${Math.round(p.usd / 1000)}K до ${p.dist}% від ціни`;
            case 'oi_change': return `відкритий інтерес ≥ ${p.pct}%${DIR[p.dir] || ''} за ${PERIOD[p.period] || p.period}`;
            case 'corr': return `кореляція з BTC ≤ ${p.max}%`;
            case 'funding': return `фандинг ≥ ±${p.rate}%`;
            case 'listing': return 'нова монета на біржі';
            case 'formation': return [p.form === 'any' ? 'будь-яка формація' : R.FORMS[p.form], p.style === 'any' ? '' : R.FORM_TF[p.style] + 'm', p.side === 'any' ? '' : p.side.toUpperCase()].filter(Boolean).join(', ');
        }
        return r.type;
    }
    function scopeText(r) {
        if (r.type === 'listing') return 'усі';
        const s = r.scope || {}, list = (s.symbols || []).map(coin).join(', ');
        return s.mode === 'all' ? 'усі' : s.mode === 'except' ? `усі, крім ${list}` : list;
    }

    function renderRules() {
        if (!state.rules.length) { $('saRules').innerHTML = '<p class="lv-empty">Серверних алертів ще немає.</p>'; return; }
        $('saRules').innerHTML = `<div class="lv-wrap"><table class="lv-table"><thead><tr><th>Назва</th><th>Умова</th><th>Монети</th><th>Telegram</th><th>Востаннє</th><th></th></tr></thead><tbody>${state.rules.map(r => `<tr class="${r.active ? '' : 'sa-off'}">
<td>${esc(r.name)}</td><td>${esc(describe(r))}</td><td>${esc(scopeText(r))}</td><td>${r.telegram ? 'так' : 'ні'}</td>
<td>${r.last_fired_at ? esc(new Date(r.last_fired_at).toLocaleString('uk-UA')) : '—'}</td>
<td class="sa-acts"><button type="button" class="lv-btn" data-sa="toggle" data-id="${r.id}">${r.active ? 'Пауза' : 'Увімкнути'}</button>
<button type="button" class="lv-btn" data-sa="edit" data-id="${r.id}">Змінити</button>
<button type="button" class="lv-btn" data-sa="del" data-id="${r.id}">Видалити</button></td></tr>`).join('')}</tbody></table></div>`;
    }

    function renderEvents() {
        if (!state.events.length) { $('saEvents').innerHTML = '<p class="lv-empty">Спрацювань ще не було.</p>'; return; }
        $('saEvents').innerHTML = state.events.map(e => `<div class="sa-ev"><time>${esc(new Date(e.created_at).toLocaleString('uk-UA'))}</time>
<span><b>${esc(coin(e.symbol || ''))}</b> · ${esc(e.rule_name)}: ${esc(e.text)}</span></div>`).join('');
    }

    function render() {
        const a = state.auth, ok = !!(a && a.signedIn);
        $('saGate').hidden = ok; $('saGo').hidden = ok; $('saMain').hidden = !ok;
        if (!ok) return;
        $('saSave').textContent = state.edit ? 'Зберегти зміни' : 'Додати алерт';
        $('saCancel').hidden = !state.edit;
        $('saMsg').textContent = state.msg;
        const t = state.tg;
        $('saTgState').textContent = !t ? 'Telegram не підключено: спрацювання видно лише тут.'
            : `Підключено: чат ${t.chat_id}, токен …${t.token_hint || ''}.` + (t.test_requested_at ? ' Тестове повідомлення надійде протягом хвилини.' : '')
              + (t.last_error ? ` Остання помилка доставки: ${t.last_error}` : t.last_ok_at ? ` Остання доставка: ${new Date(t.last_ok_at).toLocaleString('uk-UA')}.` : '');
        $('saTgTest').hidden = $('saTgDel').hidden = !t;
        $('saTgSave').textContent = t ? 'Замінити токен' : 'Підключити';
        renderRules(); renderEvents();
    }

    // Нові спрацювання — ті, що з'явилися після першого читання: писк, а з увімкненим озвучуванням — голос
    async function loadEvents(c) {
        const e = await c.from('alert_events').select('id,rule_name,symbol,text,created_at').order('id', { ascending: false }).limit(30);
        if (e.error) throw new Error(e.error.message);
        state.events = e.data || [];
        const seen = state.lastEvent, fresh = seen === null ? [] : state.events.filter(x => x.id > seen);
        state.lastEvent = state.events.reduce((m, x) => Math.max(m, x.id), seen || 0);
        if (!fresh.length) return;
        if (window.beep) window.beep(680);
        if (voiceOn()) window.scopeVoice.say(window.VoiceCore.alertPhrases([...fresh].reverse()));
    }

    async function load() {
        const c = sb();
        try { state.auth = window.scopeAuth ? await window.scopeAuth.status() : null; } catch (e) { state.auth = null; }
        if (!c || !state.auth || !state.auth.signedIn) { render(); return; }
        try {
            const r = await c.from('alert_rules').select('id,name,type,params,scope,telegram,cooldown_min,active,last_fired_at').order('id');
            if (r.error) throw new Error(r.error.message);
            state.rules = r.data || [];
            const t = await c.from('alert_telegram').select('chat_id,token_hint,test_requested_at,last_ok_at,last_error').limit(1);
            if (t.error) throw new Error(t.error.message);
            state.tg = (t.data && t.data[0]) || null;
            await loadEvents(c);
        } catch (e) { state.msg = /does not exist|schema cache/i.test(String(e.message)) ? 'Серверні алерти ще не встановлені на сервері Scope.' : 'Не вдалося прочитати алерти: ' + (e.message || e); }
        render();
    }

    // Поки вкладка відкрита — нові спрацювання раз на 30 с зі звуком; з озвучуванням — з будь-якої вкладки сайту, навіть згорнутого
    function poll() {
        clearInterval(state.timer);
        state.timer = setInterval(async () => {
            const v = $('view-alerts');
            if (!voiceOn() && (document.hidden || !v || v.classList.contains('hidden'))) return;
            const c = sb(); if (!c) return;
            if (!state.auth || !state.auth.signedIn) { if (voiceOn()) await load(); return; }
            try { await loadEvents(c); renderEvents(); } catch (e) { /* наступна спроба через 30 с */ }
        }, 30000);
    }

    async function call(name, args, okMsg) {
        if (state.busy) return false;
        const c = sb(); if (!c) return false;
        state.busy = true; state.msg = 'Зберігаю…'; render();
        try {
            const r = await c.rpc(name, args);
            if (r.error) throw new Error(/mfa/i.test(r.error.message) ? 'потрібна підтверджена 2FA (вкладка «Торгівля»)'
                : /too many/i.test(r.error.message) ? 'не більше 30 алертів' : /telegram token/i.test(r.error.message) ? 'токен має вигляд 123456789:AA… (від @BotFather)'
                : /telegram chat/i.test(r.error.message) ? 'Chat ID — число (у групи з мінусом) або @назва каналу' : r.error.message);
            state.msg = okMsg; return true;
        } catch (e) { state.msg = 'Не вдалося: ' + (e.message || e); return false; }
        finally { state.busy = false; render(); }
    }

    async function save() {
        const raw = readForm();
        if (R.ONE_SHOT.has(raw.type) && raw.scope.symbols.length !== 1) { state.msg = `Для перетину ${raw.type === 'price_cross' ? 'ціни' : 'лінії'} вкажіть одну монету.`; render(); return; }
        const rule = R.normalizeRule(raw);
        if (!rule) { state.msg = raw.type === 'price_cross' ? 'Вкажіть ціну.' : raw.type === 'trend_cross' ? 'Вкажіть час і ціну двох різних точок лінії.' : 'Вкажіть хоча б одну монету або оберіть «усі».'; render(); return; }
        const ok = await call('alert_save', { p_id: state.edit, p_name: rule.name, p_type: rule.type, p_params: rule.params, p_scope: rule.scope, p_telegram: rule.telegram, p_cooldown: rule.cooldownMin },
            state.edit ? 'Алерт змінено.' : 'Алерт додано. Сервер перевірятиме його раз на хвилину.');
        if (ok) { state.edit = null; fillForm(null); await load(); }
    }

    async function onRuleAction(ev) {
        const b = ev.target.closest('[data-sa]'); if (!b) return;
        const id = +b.dataset.id, row = state.rules.find(r => r.id === id); if (!row) return;
        if (b.dataset.sa === 'edit') { state.edit = id; fillForm(row); state.msg = `Змінюєте «${row.name}».`; render(); $('saName').focus(); return; }
        if (b.dataset.sa === 'toggle') { if (await call('alert_toggle', { p_id: id, p_active: !row.active }, row.active ? 'Алерт на паузі.' : 'Алерт увімкнено.')) await load(); return; }
        if (b.dataset.sa === 'del' && confirm(`Видалити алерт «${row.name}»?`)) { if (await call('alert_delete', { p_id: id }, 'Алерт видалено.')) await load(); }
    }

    async function tgSave() {
        const tok = $('saTgTok').value.trim(), chat = $('saTgChat').value.trim();
        if (!tok || !chat) { state.msg = 'Вставте токен бота й Chat ID.'; render(); return; }
        const ok = await call('alert_tg_save', { p_token: tok, p_chat: chat }, 'Telegram підключено. Тестове повідомлення надійде протягом хвилини.');
        $('saTgTok').value = '';           // токен не лишається на сторінці
        if (ok) await load();
    }

    function bind() {
        $('saType').innerHTML = Object.entries(R.TYPES).map(([k, v]) => `<option value="${k}">${esc(v)}</option>`).join('');
        $('sa_form').insertAdjacentHTML('beforeend', Object.entries(R.FORMS).map(([k, v]) => `<option value="${k}">${esc(v)}</option>`).join(''));
        $('saType').addEventListener('change', syncFields);
        $('saSave').addEventListener('click', save);
        $('saCancel').addEventListener('click', () => { state.edit = null; state.msg = ''; fillForm(null); render(); });
        $('saReload').addEventListener('click', load);
        const voiceNote = () => { $('saVoiceNote').textContent = window.scopeVoice.status(); };
        $('saVoice').checked = voiceOn();
        $('saVoice').addEventListener('change', () => { window.scopeVoice.set($('saVoice').checked); $('saVoice').checked = voiceOn(); voiceNote(); });
        voiceNote();
        poll();
        if (voiceOn()) load();
        $('saRules').addEventListener('click', onRuleAction);
        $('saTgSave').addEventListener('click', tgSave);
        $('saTgTest').addEventListener('click', async () => { if (await call('alert_tg_test', {}, 'Тестове повідомлення надійде протягом хвилини.')) await load(); });
        $('saTgDel').addEventListener('click', async () => { if (confirm('Відключити Telegram і видалити токен із сервера?') && await call('alert_tg_delete', {}, 'Telegram відключено, токен видалено.')) await load(); });
        $('saGo').addEventListener('click', () => window.openTab('trade', $('nav-trade')));
        fillForm(null);
    }

    // Інструмент «🔔 Алерт» на графіку: заповнює форму «ціна перетне» для монети і рівня, який обрав користувач.
    // Нічого не зберігає: правило з'явиться лише після натискання «Додати алерт».
    window.prefillServerAlert = function (o) {
        if (!$('saForm') || !o || !o.symbol || !Number.isFinite(+o.price)) return;
        const sym = String(o.symbol).toUpperCase(), price = Number((+o.price).toPrecision(6));
        state.edit = null;
        fillForm(null);
        $('saType').value = 'price_cross';
        syncFields();
        $('sa_price').value = price;
        $('sa_dir').value = 'any';
        $('saSyms').value = coin(sym);
        $('saName').value = coin(sym) + ' ' + price;
        state.msg = `Перевірте рівень ${price} для ${coin(sym)} і натисніть «Додати алерт».`;
        if (window.openTab) window.openTab('alerts', $('nav-alerts'));
        const f = $('saForm');
        if (f && f.scrollIntoView) f.scrollIntoView({ block: 'start' });
    };

    // «🔔 На лінію» на графіку монети: форма «перетин трендової лінії» з двома точками останньої трендової лінії. Теж нічого не зберігає.
    window.prefillTrendAlert = function (o) {
        const sym = o && String(o.symbol || '').toUpperCase();
        const rule = o && R.normalizeRule({ type: 'trend_cross', params: o.line, scope: { mode: 'list', symbols: [sym] } });
        if (!$('saForm') || !rule) return;
        const p = rule.params;
        state.edit = null;
        fillForm({ name: coin(sym) + ' лінія', type: 'trend_cross', scope: rule.scope, cooldown_min: 15,
            params: { ...p, p1: Number(p.p1.toPrecision(6)), p2: Number(p.p2.toPrecision(6)) } });
        state.msg = `Лінія ${coin(sym)} зараз ≈ ${linePrice(p)}. Перевірте напрям і натисніть «Додати алерт».`;
        if (window.openTab) window.openTab('alerts', $('nav-alerts'));
        if ($('saForm').scrollIntoView) $('saForm').scrollIntoView({ block: 'start' });
    };

    // Монети з ваших правил для фільтра 🔔 у «Скринері»: Set монет; 'all', якщо є правило на всі монети; null — не ввійшли
    window.alertSymbols = async function () {
        const c = sb();
        let a = null;
        try { a = window.scopeAuth ? await window.scopeAuth.status() : null; } catch (e) { a = null; }
        if (!c || !a || !a.signedIn) return null;
        const r = await c.from('alert_rules').select('type,scope,active');
        if (r.error) return null;
        const out = new Set();
        for (const row of r.data || []) {
            if (row.active === false || row.type === 'listing' || (row.type === 'formation' && (row.scope || {}).mode !== 'list')) continue;
            const sc = row.scope || {};
            if (sc.mode && sc.mode !== 'list') return 'all';
            (sc.symbols || []).forEach(x => out.add(x));
        }
        return out;
    };

    window.renderServerAlerts = load;
    window.addEventListener('DOMContentLoaded', () => { if ($('saPanel') && R) bind(); });
})();
