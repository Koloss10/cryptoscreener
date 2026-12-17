# cf-probe

Пробний Cloudflare Worker `scope-probe`: перевіряє, чи відповідають публічні API бірж (Binance, Bybit, OKX, Bitget, Gate, MEXC)
на запити з мережі Cloudflare. Потрібен, щоб вирішити, чи переносити збирач даних із GitHub Actions на Cloudflare Workers.

- Код: `index.js` (лише публічні GET, без ключів і даних користувача, нічого не зберігає).
- Розгортання: Cloudflare Workers Builds з цієї теки (`wrangler.jsonc`, імʼя `scope-probe`).
- Результат: JSON за адресою Worker на `*.workers.dev` — дата-центр Cloudflare і статус кожної біржі.
- Після рішення Worker можна видалити в панелі Cloudflare.
