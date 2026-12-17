// Звіти про помилки JS у Sentry (проєкт okavo-scope, організація koloss, сервери в ЄС).
// Лише на опублікованому сайті; лише помилки — без запису екрана (Replay), без трасування,
// без даних користувача: усе проходить через SentryClean (sentry-core.js).
(function () {
    const S = window.Sentry, C = window.SentryClean;
    if (!S || !C || !C.shouldStart(location.hostname)) return;
    try {
        S.init({
            dsn: 'https://7f17d0c2d2007e41b3c2eb22bc34ba80@o4512438054551552.ingest.de.sentry.io/4512619502501968',
            environment: 'production',
            sendDefaultPii: false,
            tracesSampleRate: 0,
            maxBreadcrumbs: 30,
            beforeBreadcrumb: b => C.cleanBreadcrumb(b),
            beforeSend: ev => C.cleanEvent(ev)
        });
    } catch (e) { /* звіти про помилки не повинні ламати сторінку */ }
})();
