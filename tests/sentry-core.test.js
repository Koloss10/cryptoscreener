// Юніт-тести очищення звітів про помилки перед відправкою в Sentry: node --test tests/
const test = require('node:test');
const assert = require('node:assert/strict');
const S = require('../js/shell/sentry-core.js');

test('scrubUrl: прибирає параметри й #-частину (там бувають токени входу)', () => {
    assert.equal(S.scrubUrl('https://koloss10.github.io/cryptoscreener/?a=1#access_token=xyz'),
        'https://koloss10.github.io/cryptoscreener/');
    assert.equal(S.scrubUrl('https://x.supabase.co/rest/v1/bots?user_id=eq.5'), 'https://x.supabase.co/rest/v1/bots');
    assert.equal(S.scrubUrl(''), '');
    assert.equal(S.scrubUrl(undefined), undefined);
});

test('scrubText: замінює пошту, JWT і довгі ключі', () => {
    assert.equal(S.scrubText('fail for ivan.p@gmail.com'), 'fail for [пошта]');
    assert.equal(S.scrubText('token eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxIn0.abcDEF_123-x'), 'token [токен]');
    assert.equal(S.scrubText('key=AbCdEf0123456789AbCdEf0123'), 'key=[ключ]');
    assert.equal(S.scrubText('TypeError: x is undefined'), 'TypeError: x is undefined');
});

test('cleanEvent: прибирає користувача, заголовки, cookie і чистить адреси та тексти', () => {
    const ev = {
        user: { email: 'a@b.com', ip_address: '1.2.3.4' },
        message: 'bad a@b.com',
        request: { url: 'https://s/?q=1#t=2', headers: { Referer: 'https://s/?x=1', 'User-Agent': 'UA' }, cookies: 'c=1', query_string: 'q=1' },
        exception: { values: [{ type: 'Error', value: 'user a@b.com failed' }] },
        breadcrumbs: [{ category: 'fetch', data: { url: 'https://api/x?k=1' }, message: 'm a@b.com' }],
        extra: { email: 'a@b.com' }
    };
    const out = S.cleanEvent(ev);
    assert.equal(out.user, undefined);
    assert.equal(out.extra, undefined);
    assert.equal(out.message, 'bad [пошта]');
    assert.equal(out.request.url, 'https://s/');
    assert.equal(out.request.cookies, undefined);
    assert.equal(out.request.query_string, undefined);
    assert.deepEqual(out.request.headers, { 'User-Agent': 'UA' });
    assert.equal(out.exception.values[0].value, 'user [пошта] failed');
    assert.equal(out.breadcrumbs[0].data.url, 'https://api/x');
    assert.equal(out.breadcrumbs[0].message, 'm [пошта]');
    assert.equal(ev.user.email, 'a@b.com', 'вхідна подія не змінюється');
});

test('cleanBreadcrumb: відкидає консоль і введення, решту чистить', () => {
    assert.equal(S.cleanBreadcrumb({ category: 'console', message: 'x' }), null);
    assert.equal(S.cleanBreadcrumb({ category: 'ui.input' }), null);
    assert.deepEqual(S.cleanBreadcrumb({ category: 'xhr', data: { url: 'https://a/b?c=1' } }),
        { category: 'xhr', data: { url: 'https://a/b' } });
});

test('initOptions: IP, cookie, заголовки, тіла запитів і параметри адрес не збираються', () => {
    const o = S.initOptions('https://k@x.ingest.de.sentry.io/1');
    assert.equal(o.dsn, 'https://k@x.ingest.de.sentry.io/1');
    assert.equal(o.tracesSampleRate, 0);
    assert.deepEqual(o.dataCollection, {
        userInfo: false, cookies: false, httpHeaders: false, httpBodies: [], urlQueryParams: false, stackFrameVariables: false
    });
    assert.equal(o.beforeSend({ user: { email: 'a@b.com' } }).user, undefined);
    assert.equal(o.beforeBreadcrumb({ category: 'console' }), null);
});

test('shouldStart: працює лише на опублікованому сайті', () => {
    assert.equal(S.shouldStart('koloss10.github.io'), true);
    assert.equal(S.shouldStart('localhost'), false);
    assert.equal(S.shouldStart('127.0.0.1'), false);
});
