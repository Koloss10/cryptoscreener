// Cloudflare Worker для копій сайту на *.workers.dev (Workers «cryptoscreener» і «scope-probe» збираються з цього репозиторію).
// Сайт віддається як статичні файли (env.ASSETS), як і раніше. Додатково /__probe — пробна перевірка, чи відповідають
// публічні API бірж на запити з мережі Cloudflare (cf-probe/index.js: лише публічні GET, без ключів, нічого не зберігає).
// Основний сайт — GitHub Pages; цей файл на нього не впливає.
import probe from './cf-probe/index.js';

export default {
    async fetch(request, env) {
        const url = new URL(request.url);
        if (url.pathname === '/__probe') return probe.fetch(request);
        return env.ASSETS.fetch(request);
    },
};
