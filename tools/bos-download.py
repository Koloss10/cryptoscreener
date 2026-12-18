"""Завантаження хвилинних свічок Binance USDT-M з публічного архіву data.binance.vision (через S3) для tools/bos-backtest.mjs.
Запуск: python3 -I tools/bos-download.py <тека>
Вихід: <out>/<SYM>.bin — записи по 24 байти: int32 хвилина від 2026-01-01 UTC, float32 open, high, low, close, quote_volume."""
import io, os, re, sys, zipfile, urllib.request, concurrent.futures as cf
import numpy as np

BASE = 'https://s3-ap-northeast-1.amazonaws.com/data.binance.vision'
OUT = sys.argv[1]
EPOCH_MIN = 1767225600 // 60  # 2026-01-01
MONTHS = ['2026-05', '2026-06', '2026-07', '2026-08', '2026-09', '2026-10', '2026-11']
DAYS = ['2026-12-%02d' % d for d in range(1, 18)]
os.makedirs(OUT, exist_ok=True)


def get(url):
    for _ in range(4):
        try:
            with urllib.request.urlopen(url, timeout=60) as r:
                return r.read()
        except urllib.error.HTTPError as e:
            if e.code == 404:
                return None
        except Exception:
            pass
    return None


def symbols():
    out, marker = [], ''
    while True:
        x = get(BASE + '?prefix=data/futures/um/monthly/klines/&delimiter=/&marker=' + marker).decode()
        ps = re.findall(r'<Prefix>data/futures/um/monthly/klines/([^/<]+)/</Prefix>', x)
        out += ps
        if '<IsTruncated>true' not in x or not ps:
            break
        marker = 'data/futures/um/monthly/klines/' + ps[-1] + '/'
    return sorted(s for s in set(out) if re.fullmatch(r'[A-Z0-9]+USDT', s))


def parse(z):
    with zipfile.ZipFile(io.BytesIO(z)) as f:
        raw = f.read(f.namelist()[0]).decode()
    lines = [l for l in raw.splitlines() if l and l[0].isdigit()]
    if not lines:
        return None
    a = np.array([l.split(',') for l in lines])
    t = a[:, 0].astype(np.int64) // 60000 - EPOCH_MIN
    v = a[:, [1, 2, 3, 4, 7]].astype(np.float32)
    rec = np.zeros(len(t), dtype=[('t', '<i4'), ('v', '<f4', 5)])
    rec['t'] = t
    rec['v'] = v
    return rec


def one(sym):
    path = os.path.join(OUT, sym + '.bin')
    if os.path.exists(path):
        return sym, 'skip'
    parts = []
    for m in MONTHS:
        z = get(f'{BASE}/data/futures/um/monthly/klines/{sym}/1m/{sym}-1m-{m}.zip')
        if z:
            parts.append(parse(z))
    if not parts or not get(f'{BASE}/data/futures/um/daily/klines/{sym}/1m/{sym}-1m-{DAYS[0]}.zip'):
        pass
    for d in DAYS:
        z = get(f'{BASE}/data/futures/um/daily/klines/{sym}/1m/{sym}-1m-{d}.zip')
        if z:
            parts.append(parse(z))
    parts = [p for p in parts if p is not None]
    if not parts:
        return sym, 'none'
    rec = np.concatenate(parts)
    rec = rec[np.argsort(rec['t'], kind='stable')]
    rec.tofile(path + '.tmp')
    os.replace(path + '.tmp', path)
    return sym, len(rec)


if __name__ == '__main__':
    syms = symbols()
    print('symbols', len(syms), flush=True)
    with cf.ThreadPoolExecutor(16) as ex:
        for i, (s, r) in enumerate(ex.map(one, syms)):
            if i % 20 == 0:
                print(i, s, r, flush=True)
    print('done', flush=True)
