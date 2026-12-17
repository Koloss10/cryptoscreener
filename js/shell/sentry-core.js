// Очищення звітів про помилки перед відправкою в Sentry.
// Межа проєкту: дані користувача (пошта, токени, ключі, IP) зовнішнім сервісам не передаються.
// Тому прибираємо користувача, cookie, заголовки з адресами, параметри адрес і #-частину
// (Supabase кладе туди токени входу), а в текстах замінюємо пошту, JWT і довгі ключі.
// Чиста логіка без DOM — тестується в Node: tests/sentry-core.test.js
(function (root) {
    const HOST = 'koloss10.github.io';
    const EMAIL = /[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi;
    const JWT = /eyJ[\w-]+\.[\w-]+\.[\w-]+/g;
    const LONG_KEY = /\b[A-Za-z0-9_-]{24,}\b/g;
    const DROP_CRUMBS = ['console', 'ui.input'];

    function scrubUrl(u) {
        if (typeof u !== 'string') return u;
        return u.split('#')[0].split('?')[0];
    }

    function scrubText(s) {
        if (typeof s !== 'string') return s;
        return s.replace(JWT, '[токен]').replace(EMAIL, '[пошта]').replace(LONG_KEY, '[ключ]');
    }

    function cleanData(data) {
        if (!data || typeof data !== 'object') return data;
        const out = {};
        for (const k of Object.keys(data)) {
            const v = data[k];
            out[k] = (k === 'url' || k === 'from' || k === 'to') ? scrubUrl(v) : scrubText(v);
        }
        return out;
    }

    function cleanBreadcrumb(b) {
        if (!b || DROP_CRUMBS.includes(b.category)) return null;
        const out = { ...b };
        if (out.message) out.message = scrubText(out.message);
        if (out.data) out.data = cleanData(out.data);
        return out;
    }

    function cleanRequest(r) {
        if (!r) return r;
        const headers = r.headers && r.headers['User-Agent'] ? { 'User-Agent': r.headers['User-Agent'] } : undefined;
        const out = { url: scrubUrl(r.url) };
        if (headers) out.headers = headers;
        return out;
    }

    function cleanException(ex) {
        if (!ex || !Array.isArray(ex.values)) return ex;
        return { ...ex, values: ex.values.map(v => ({ ...v, value: scrubText(v.value) })) };
    }

    function cleanEvent(ev) {
        const out = { ...ev };
        delete out.user;
        delete out.extra;
        if (out.message) out.message = scrubText(out.message);
        if (out.request) out.request = cleanRequest(out.request);
        if (out.exception) out.exception = cleanException(out.exception);
        if (Array.isArray(out.breadcrumbs)) out.breadcrumbs = out.breadcrumbs.map(cleanBreadcrumb).filter(Boolean);
        return out;
    }

    function shouldStart(hostname) {
        return hostname === HOST;
    }

    // Налаштування Sentry.init. У @sentry/browser 11 `sendDefaultPii` більше не діє, а `dataCollection`
    // за замовчуванням збирає все, зокрема IP (infer_ip: auto). Тому кожну категорію вимикаємо явно.
    function initOptions(dsn) {
        return {
            dsn,
            environment: 'production',
            tracesSampleRate: 0,
            maxBreadcrumbs: 30,
            dataCollection: {
                userInfo: false,
                cookies: false,
                httpHeaders: false,
                httpBodies: [],
                urlQueryParams: false,
                stackFrameVariables: false
            },
            beforeBreadcrumb: b => cleanBreadcrumb(b),
            beforeSend: ev => cleanEvent(ev)
        };
    }

    const api = { scrubUrl, scrubText, cleanBreadcrumb, cleanEvent, shouldStart, initOptions };
    if (typeof module !== 'undefined' && module.exports) module.exports = api;
    else root.SentryClean = api;
})(typeof window !== 'undefined' ? window : globalThis);
