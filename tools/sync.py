# -*- coding: utf-8 -*-
"""
Грошык — синхронизация каталога.
Тянет категории, товары и цены из API приложения «Мой Грошык» (SmartApp, api.eurotorg.by:10111/Json)
и перезаписывает data/catalog.js. Работает на стандартной библиотеке Python + curl.exe (есть в Windows 10+).

Купоны Грошыка берутся со страницы groshyk.by/coupon/, акции и листовка Копеечки — с kopeechka.by/promotions,
акции, купоны и акционный каталог Соседей — с sosedi.by (data-initial + local/api/getListProducts.php).

Запуск:  python tools/sync.py            — быстрое обновление (список товаров + детали для новых/изменившихся)
         python tools/sync.py --full     — перекачать детали всех товаров (бренд, описание, старая цена)
         python tools/sync.py --no-details — только список (совсем быстро, без описаний)
         python tools/sync.py --partners — обновить только акции Копеечки и Соседей (каталог Грошыка не трогаем)
"""
import concurrent.futures as futures
import datetime as dt
import html as _html
import json
import math
import os
import re
import subprocess
import sys
import time

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
DATA_FILE = os.path.join(ROOT, "data", "catalog.js")
CACHE_FILE = os.path.join(ROOT, "tools", "details_cache.json")

GW_URL = "https://api.eurotorg.by:10111/Json"
GW_SERVICE = "68D832C2-E81B-4819-9F81-CA30D74B5E40"
COUPON_URL = "https://groshyk.by/coupon/"
BEL_MONTHS = {"лістапада": "ноября", "снежня": "декабря", "студзеня": "января", "лютага": "февраля",
              "сакавіка": "марта", "красавіка": "апреля", "мая": "мая", "чэрвеня": "июня", "ліпеня": "июля",
              "жніўня": "августа", "верасня": "сентября", "кастрычніка": "октября"}
KOP_PROMO_URL = "https://kopeechka.by/promotions/"
KOP_LEAFLET_URL = "https://kopeechka.by/promotions/listovka"
SOS_BASE = "https://sosedi.by"
SOS_STOCK_URL = "https://sosedi.by/stock/"
SOS_PRODUCTS_API = "https://sosedi.by/local/api/getListProducts.php"
LEAFLET_DIR = os.path.join(ROOT, "data", "leaflets")
UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36"
CURL = "curl.exe" if os.name == "nt" else "curl"  # Windows 10+ и Linux-раннеры GitHub Actions
# без этого окна консоли мелькали бы при каждом вызове curl из pythonw (задача Планировщика)
NO_WINDOW = getattr(subprocess, "CREATE_NO_WINDOW", 0) if os.name == "nt" else 0
STORE = {"id": "9cc37669-3afd-43cf-a2e8-f9fcc5e922b3", "title": "Грошык", "address": "Гомель, пр-т Октября, 26"}

WEIGHTED_CATS = {102, 100, 131}       # овощи/фрукты, мясо/рыба/колбасы, рыба/соленья — тут 1 кг обычно весовой
PACK_WORDS = re.compile(r"фас|уп\.|упак|пакет|вакуум|вак\.|плёнк|пленк|сетк|коробк|банк|бутыл|пэт|тетра|дой|стакан|лоток", re.I)
WEIGHT_MARK = re.compile(r"(?<![а-яa-z])вес\.?(?![а-яa-z])|\(вес\)|весов|на развес|развес", re.I)
RE_KG = re.compile(r"(\d+(?:[.,]\d+)?)\s*(?:кг|kg)")
RE_G = re.compile(r"(\d+(?:[.,]\d+)?)\s*(?:гр\.?|г)(?![а-яa-z])")
RE_ML = re.compile(r"(\d+(?:[.,]\d+)?)\s*(?:мл|ml)(?![а-яa-z])")
RE_L = re.compile(r"(\d+(?:[.,]\d+)?)\s*(?:л|l)(?![а-яa-z])")
RE_PCS = re.compile(r"(\d+)\s*шт")


def log(msg):
    print(msg, flush=True)


# ------------------------------------------------------------------ gateway
def curl_call(method, data=None, timeout=40, retries=3):
    """POST к SmartApp-шлюзу через curl.exe (системный TLS)."""
    body = json.dumps({"CRC": "", "Packet": {"VersionNumber": "001", "JWT": "", "MethodName": method,
                                               "ServiceNumber": GW_SERVICE, "Data": data or {}}}, ensure_ascii=False)
    payload = body.encode("utf-8")
    last_err = None
    for attempt in range(retries):
        try:
            p = subprocess.run([CURL, "-s", "--max-time", str(timeout), "-X", "POST", GW_URL,
                                "-H", "Content-Type: application/json; charset=utf-8",
                                "-H", "Accept: application/json", "--data-binary", "@-"],
                               input=payload, stdout=subprocess.PIPE, stderr=subprocess.PIPE, creationflags=NO_WINDOW)
            txt = p.stdout.decode("utf-8", "replace").strip()
            if not txt:
                last_err = "empty response"
                time.sleep(0.6 * (attempt + 1))
                continue
            obj = json.loads(txt)
            tbl = obj.get("Table") if isinstance(obj, dict) else None
            if not tbl:
                last_err = "no Table in response: " + txt[:160]
                time.sleep(0.4 * (attempt + 1))
                continue
            first = tbl[0]
            if isinstance(first, dict) and "Error" in first and len(tbl) == 1:
                last_err = f"gateway error {first.get('Error')}: {first.get('ErrorDescription')}"
                # 666 «Ошибка SQL» бывает разовой — пробуем ещё
                time.sleep(0.5 * (attempt + 1))
                continue
            return tbl
        except Exception as e:  # noqa
            last_err = repr(e)
            time.sleep(0.5 * (attempt + 1))
    raise RuntimeError(f"{method} failed: {last_err}")


# ------------------------------------------------------------------ parsing helpers
def parse_weight_g(title, cat_id=None):
    """Вес/объём из названия в граммах (мл≈г). None, если не нашли."""
    t = title.lower()
    # диапазон вроде «7-18 кг» — это не вес упаковки, выкидываем его перед разбором
    t_kg = re.sub(r"\d+(?:[.,]\d+)?\s*[-–]\s*\d+(?:[.,]\d+)?\s*(?:кг|kg)", " ", t)
    m = RE_KG.findall(t_kg)
    if m:
        v = float(m[-1].replace(",", "."))
        if 0.01 <= v <= 50:
            return int(round(v * 1000))
    # чай «25*1.5г», таблетки «10х2г» -> суммарный вес
    m = re.search(r"(\d+)\s*[*xх×]\s*(\d+(?:[.,]\d+)?)\s*(?:г|гр\.?)(?![а-яa-z])", t)
    if m:
        total = int(m.group(1)) * float(m.group(2).replace(",", "."))
        if 1 <= total <= 20000:
            return int(round(total))
    m = RE_G.findall(t)
    if m:
        v = float(m[-1].replace(",", "."))
        if 1 <= v <= 20000:
            return int(round(v))
    # «12л» в тетрадях — это листы, а не литры; «35л» у пакетов для мусора — объём пакета
    skip_liquid = (cat_id == 172) or ("тетрад" in t) or ("пакет" in t) or ("мешк" in t) or ("блок" in t and "ролик" in t)
    if not skip_liquid:
        m = RE_ML.findall(t)
        if m:
            v = float(m[-1].replace(",", "."))
            if 1 <= v <= 20000:
                return int(round(v))
        m = RE_L.findall(t)
        if m:
            v = float(m[-1].replace(",", "."))
            if 0.05 <= v <= 50:
                return int(round(v * 1000))
    return None


def parse_pcs(title):
    m = RE_PCS.findall(title.lower())
    if m:
        vals = [int(x) for x in m if 2 <= int(x) <= 1000]
        if vals:
            return vals[-1]
    return None


def is_weighted(title, cat_id, weight_g):
    if WEIGHT_MARK.search(title):
        return True
    if weight_g == 1000 and cat_id in WEIGHTED_CATS and not PACK_WORDS.search(title):
        return True
    return False


def pretty_brand(raw):
    """«БАРИЛЛА РУС, РОССИЯ» -> «Барилла Рус»; «Савушкин продукт» оставляем как есть."""
    if not raw:
        return ""
    s = raw.strip().split(",")[0].strip().strip('"').strip()
    if "(" in s and ")" not in s:
        s = s.split("(")[0].strip()
    s = re.sub(r"\s+", " ", s)
    if not s:
        return ""
    # если всё капсом — приводим к «Слово Слово»
    letters = [c for c in s if c.isalpha()]
    if letters and all(c.isupper() for c in letters):
        words = s.split()
        return " ".join(w.capitalize() if len(w) > 2 else w for w in words)
    return s


def bump_image_url(url):
    if not url:
        return None
    return re.sub(r"Height=\d+&Width=\d+", "Height=500&Width=500", url)


def parse_details(detail_tbl):
    """Из ответа GetProductPage достаём бренд, описание, картинку, обычную цену, скидку."""
    t = detail_tbl[0] if isinstance(detail_tbl, list) and detail_tbl else {}
    out = {"brand": "", "description": "", "image": None, "regular": None, "discount": None, "changeQty": t.get("EnableChangeQuantity")}
    favs = t.get("FavoriteShopPrice") or []
    if favs and isinstance(favs[0], dict):
        out["discount"] = favs[0].get("Discount")
    regs = t.get("Price") or []
    if regs and isinstance(regs[0], dict) and isinstance(regs[0].get("Price"), (int, float)):
        out["regular"] = round(float(regs[0]["Price"]), 2)
    props_all = {}
    desc_lines = []
    for tab in (t.get("ProductProperty") or []):
        tab_name = (tab.get("TabName") or "").strip()
        for grp in (tab.get("PropertyGroups") or []):
            gname = (grp.get("GroupName") or "").strip()
            for prop in (grp.get("GroupProperty") or []):
                nm = (prop.get("PropertyName") or "").strip()
                val = prop.get("PropertyValue")
                if not isinstance(val, str):
                    continue
                val = re.sub(r"\s+", " ", val).strip()
                if not val or nm in props_all:
                    continue
                props_all[nm] = val
                low = nm.lower()
                if "бренд" in low or "торгов" in low and "марк" in low:
                    if not out["brand"]:
                        out["brand"] = val
                if tab_name.lower().startswith("описан"):
                    if nm.lower() in ("артикул товара", "артикул"):
                        continue
                    if len(val) >= 2:
                        desc_lines.append((nm, val))
    if not out["brand"]:
        for k, v in props_all.items():
            if "бренд" in k.lower():
                out["brand"] = v
                break
    # описание: сначала «Описание товара», потом «Состав», потом остальное
    order = {"описание товара": 0, "состав товара": 1, "состав": 1, "условия и сроки хранения товара": 3, "срок годности": 3}
    desc_lines.sort(key=lambda kv: order.get(kv[0].lower(), 2))
    parts = []
    for nm, val in desc_lines:
        if val in ("-", "нет", "Нет", "не указано", "Не указано"):
            continue
        parts.append(f"{nm}: {val}" if nm.lower() not in ("описание товара", "описание") else val)
    desc = "\n".join(parts).strip()
    if len(desc) > 700:
        desc = desc[:697].rstrip() + "…"
    out["description"] = desc
    out["brand"] = pretty_brand(out["brand"])
    imgs = t.get("ImageURL") or []
    if imgs:
        out["image"] = bump_image_url(imgs[0])
    return out


# ------------------------------------------------------------------ купоны с сайта groshyk.by/coupon/
def fetch_url(url, timeout=40, retries=2):
    """GET через curl.exe, возвращает текст (utf-8 или cp1251)."""
    last_err = None
    for attempt in range(retries):
        p = subprocess.run([CURL, "-s", "-L", "--compressed", "--max-time", str(timeout), "-A",
                            "Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/131.0 Safari/537.36", url],
                           stdout=subprocess.PIPE, stderr=subprocess.PIPE, creationflags=NO_WINDOW)
        raw = p.stdout
        if raw:
            head = raw[:3000]
            m = re.search(rb'charset=["\']?([a-zA-Z0-9\-]+)', head)
            cs = (m.group(1).decode() if m else "utf-8").lower()
            if cs in ("windows-1251", "cp1251", "win-1251"):
                return raw.decode("cp1251", "replace")
            return raw.decode("utf-8", "replace")
        last_err = "empty response"
        time.sleep(0.6 * (attempt + 1))
    raise RuntimeError(f"fetch {url} failed: {last_err}")


def strip_tags(s):
    import html as _html
    s = re.sub(r"<[^>]+>", " ", s or "")
    s = _html.unescape(s)
    return re.sub(r"\s+", " ", s).strip()


def translate_period(raw):
    s = raw or ""
    s = s.replace("Акцыя дзейнічае", "Акция действует").replace("дыскаўнтарах", "дискаунтерах")
    s = re.sub(r"(?<![а-яa-z])ў(?![а-яa-z])", "в", s)
    s = re.sub(r"(?<![а-яa-z])з(?![а-яa-z])", "с", s)
    s = re.sub(r"(?<![а-яa-z])па(?![а-яa-z])", "по", s)
    for bel, rus in BEL_MONTHS.items():
        s = re.sub(bel, rus, s, flags=re.I)
    return re.sub(r"\s+", " ", s).strip()


def parse_coupons_page(html):
    """Разбирает страницу groshyk.by/coupon/ -> период + список купонов."""
    m = re.search(r"Акцыя дзейнічае[^<]+", html)
    period_raw = strip_tags(m.group(0)) if m else ""
    parts = html.split('<div class="table__product">')[1:]
    items = []
    for b in parts:
        b = b.split('<div class="table__product">')[0]
        img = re.search(r'<img[^>]+src="([^"]+)"', b)
        disc = re.search(r'class="product__discount"[^>]*>([^<]+)<', b)
        title = re.search(r'class="product__title"[^>]*>(.*?)</span>', b, re.S)
        price = re.search(r'class="product__price"[^>]*>([^<]+)<', b)
        old = re.search(r'class="product__price-block-old"[^>]*>([^<]+)<', b)
        code = re.search(r'class="product__code"[^>]*>(.*?)</div>', b, re.S)
        if not (title and price and code):
            continue
        title_txt = strip_tags(title.group(1))
        try:
            pr = round(float(strip_tags(price.group(1)).replace(",", ".")), 2)
        except Exception:
            continue
        old_pr = None
        if old:
            try:
                old_pr = round(float(strip_tags(old.group(1)).replace(",", ".")), 2)
            except Exception:
                old_pr = None
        codes = re.findall(r"\d{4,}", strip_tags(code.group(1)))
        if not codes or pr <= 0:
            continue
        pct = 0
        if disc:
            mm = re.search(r"(\d+)", disc.group(1))
            if mm:
                pct = int(mm.group(1))
        if not pct and old_pr and old_pr > pr:
            pct = int(round((1 - pr / old_pr) * 100))
        items.append({
            "codes": codes,
            "title": title_txt,
            "discountPct": pct,
            "price": pr,
            "oldPrice": old_pr,
            "image": img.group(1) if img else None,
        })
    return {"periodRaw": period_raw, "period": translate_period(period_raw), "items": items}


COUPONS_CACHE_FILE = os.path.join(os.path.dirname(os.path.abspath(__file__)), "coupons_cache.json")


def load_prev_coupons():
    """Прошлые купоны: сначала tools/coupons_cache.json (его обновляет ПК и коммитит в репозиторий),
    затем data/catalog.js — на случай, если сайт groshyk.by временно недоступен или заблокирован по IP."""
    if os.path.isfile(COUPONS_CACHE_FILE):
        try:
            d = json.load(open(COUPONS_CACHE_FILE, encoding="utf-8"))
            if d.get("items"):
                return d
        except Exception:
            pass
    if not os.path.isfile(DATA_FILE):
        return None
    try:
        txt = open(DATA_FILE, encoding="utf-8").read()
        m = re.search(r"window\.GROSHYK_DATA\s*=\s*(\{.*\})\s*;?\s*$", txt, re.S)
        if m:
            return json.loads(m.group(1)).get("coupons")
    except Exception:
        pass
    return None


def save_coupons_cache(coupons):
    try:
        tmp = COUPONS_CACHE_FILE + ".tmp"
        with open(tmp, "w", encoding="utf-8", newline="\n") as f:
            json.dump(coupons, f, ensure_ascii=False, separators=(",", ":"))
        os.replace(tmp, COUPONS_CACHE_FILE)
    except OSError:
        pass


KOP_CACHE_FILE = os.path.join(os.path.dirname(os.path.abspath(__file__)), "kop_cache.json")


def save_kop_cache(kop):
    """Небольшой кэш акций Копеечки (без картинок) — ПК коммитит его в репозиторий,
    чтобы облако могло оставить прошлые акции, если kopeechka.by не отдал страницу."""
    try:
        tmp = KOP_CACHE_FILE + ".tmp"
        with open(tmp, "w", encoding="utf-8", newline="\n") as f:
            json.dump(kop, f, ensure_ascii=False, separators=(",", ":"))
        os.replace(tmp, KOP_CACHE_FILE)
    except OSError:
        pass


def load_prev_partners():
    """Прошлые partners: из data/catalog.js, плюс более свежий kop_cache.json (если есть)."""
    prev = (load_prev_data() or {}).get("partners") or {}
    if os.path.isfile(KOP_CACHE_FILE):
        try:
            d = json.load(open(KOP_CACHE_FILE, encoding="utf-8"))
            if d.get("promos"):
                prev = dict(prev)
                prev["kopeechka"] = d
        except Exception:
            pass
    return prev


# ------------------------------------------------------------------ акции Копеечки и Соседей
def fetch_bytes(url, timeout=60, retries=2):
    """GET через curl.exe, возвращает сырые байты."""
    last_err = None
    for attempt in range(retries):
        p = subprocess.run([CURL, "-s", "-L", "--compressed", "--max-time", str(timeout), "-A", UA, url],
                           stdout=subprocess.PIPE, stderr=subprocess.PIPE, creationflags=NO_WINDOW)
        if p.stdout:
            return p.stdout
        last_err = "empty response"
        time.sleep(0.5 * (attempt + 1))
    raise RuntimeError(f"fetch {url} failed: {last_err}")


def curl_post_json(url, body, timeout=40, retries=2):
    payload = json.dumps(body, ensure_ascii=False).encode("utf-8")
    last_err = None
    for attempt in range(retries):
        p = subprocess.run([CURL, "-s", "--max-time", str(timeout), "-X", "POST", url, "-A", UA,
                            "-H", "Content-Type: application/json", "-H", "Accept: application/json",
                            "-H", "X-Requested-With: XMLHttpRequest", "-H", "Origin: https://sosedi.by",
                            "-H", "Referer: https://sosedi.by/sales/", "--data-binary", "@-"],
                           input=payload, stdout=subprocess.PIPE, stderr=subprocess.PIPE, creationflags=NO_WINDOW)
        txt = p.stdout.decode("utf-8", "replace").strip()
        if txt:
            try:
                return json.loads(txt)
            except Exception as e:  # noqa
                last_err = f"bad json: {txt[:120]}"
        else:
            last_err = "empty response"
        time.sleep(0.6 * (attempt + 1))
    raise RuntimeError(f"POST {url} failed: {last_err}")


def _strip_block(s):
    s = re.sub(r"(?i)<br\s*/?>", "\n", s)
    s = re.sub(r"(?i)</(p|div|li|h\d|tr)>", "\n", s)
    s = re.sub(r"<[^>]+>", " ", s)
    s = _html.unescape(s).replace("\xa0", " ")
    lines = [re.sub(r"\s+", " ", l).strip() for l in s.split("\n")]
    lines = [re.sub(r"\s+([:;,.!?])", r"\1", l) for l in lines if l]
    return "\n".join(lines)


def html_paragraphs(s):
    """HTML -> текст с переносами строк; второй проход раскрывает экранированные теги (&lt;p&gt;)."""
    s = s or ""
    s = _strip_block(s)
    if "<" in s:
        s = _strip_block(s)
    return s


def parse_offers(text):
    """Строки вида «- Товар ... - всего 0,50 рублей...» -> [{title, text}]."""
    offers = []
    for l in (text or "").split("\n"):
        # дефис-разделитель обязательно с пробелами, чтобы «Брест-Литовск» не рвался
        m = re.match(r"^[-–—•]\s*(.+?)\s+[-–—]\s+(.+)$", l)
        if m:
            offers.append({"title": m.group(1).strip(), "text": m.group(2).strip()})
    return offers


def extract_kop_detail(h, title):
    seg = h
    m = re.search(r"(?s)<main[^>]*>(.*?)</main>", h)
    if m:
        seg = m.group(1)
    i = seg.find('class="content')
    if i > 0:
        seg = seg[i:]
    end = seg.find("О нас")
    if end > 300:
        seg = seg[:end]
    seg = re.sub(r"(?s)<script.*?</script>", " ", seg)
    seg = re.sub(r"(?s)<style.*?</style>", " ", seg)
    txt = html_paragraphs(seg)
    lines = [l for l in txt.split("\n") if l]
    out = []
    nt = re.sub(r"\s+", " ", (title or "")).strip().lower()
    for l in lines:
        if not out and (l.lower() == nt or re.fullmatch(r"\d{2}\.\d{2}\.\d{4}", l) or l in ("Подробнее", "Читать далее")):
            continue
        if l in ("О нас", "Карьера", "Акции", "Магазины"):
            break
        out.append(l)
    return "\n".join(out)


def sos_initial(html_txt, comp):
    m = re.search(r'data-component="' + re.escape(comp) + r'"\s+data-initial=\'([^\']*)\'', html_txt)
    if not m:
        return None
    try:
        return json.loads(_html.unescape(m.group(1)))
    except Exception:
        return None


def fetch_kopeechka(prev_kop):
    """Акции и акционная листовка Копеечки (kopeechka.by/promotions/). Листовка рендерится в JPG через pymupdf.
    Если сайт отдал заглушку/пустую страницу (бывает с зарубежных IP), остаются прошлые акции и данные листовки."""
    prev_kop = prev_kop or {}
    prev_leaf = prev_kop.get("leaflet") or {}
    prev_leaf_period = prev_leaf.get("period") or ""
    try:
        h = fetch_url(KOP_PROMO_URL)
    except Exception as e:  # noqa
        log(f"      Копеечка: страница акций недоступна ({e}); беру прошлые данные")
        h = ""
    leaflet = {"title": prev_leaf.get("title") or "Акционная листовка", "period": prev_leaf_period,
               "pdf": prev_leaf.get("pdf"), "pages": []}
    # верхний блок с листовкой
    if h:
        seg = h[h.find('class="action__tile"'):]
        seg = seg[:seg.find("Другие акции")] if "Другие акции" in seg else seg[:6000]
        mp = re.search(r"<p[^>]*>(.*?)</p>", seg, re.S)
        if mp:
            period = strip_tags(mp.group(1))
            if period:
                leaflet["period"] = period
        # PDF листовки
        try:
            lh = fetch_url(KOP_LEAFLET_URL)
            m = re.search(r'href="(/upload/iblock/[^"]+\.pdf)"', lh)
            if m:
                leaflet["pdf"] = "https://kopeechka.by" + m.group(1)
        except Exception:
            pass
    # страницы листовки
    prev_pages = prev_leaf.get("pages") or []
    if leaflet["pdf"]:
        try:
            pdf_bytes = fetch_bytes(leaflet["pdf"])
            import pymupdf  # необязательная зависимость: рендер страниц PDF в картинки
            doc = pymupdf.open(stream=pdf_bytes, filetype="pdf")
            os.makedirs(LEAFLET_DIR, exist_ok=True)
            for old in os.listdir(LEAFLET_DIR):
                if old.startswith("kopeechka_") and old.endswith(".jpg"):
                    try:
                        os.remove(os.path.join(LEAFLET_DIR, old))
                    except OSError:
                        pass
            pages = []
            for i, page in enumerate(doc):
                pix = page.get_pixmap(matrix=pymupdf.Matrix(1.8, 1.8))
                fn = f"kopeechka_{i + 1}.jpg"
                with open(os.path.join(LEAFLET_DIR, fn), "wb") as f:
                    f.write(pix.tobytes("jpeg", jpg_quality=80))
                pages.append("data/leaflets/" + fn)
            leaflet["pages"] = pages
        except Exception as e:  # noqa
            log(f"      листовка: не удалось отрендерить PDF ({e}); оставляю прошлые страницы")
            leaflet["pages"] = prev_pages
    else:
        leaflet["pages"] = prev_pages

    # список акций
    promos = []
    for m in re.finditer(r'<a\s[^>]*href="(/promotions/news/[^"]+)"[^>]*class="job__item"[^>]*>(.*?)</a>', h, re.S):
        href, body = m.group(1), m.group(2)
        img = re.search(r'<img[^>]+src="([^"]+)"', body)
        tt = re.search(r"<h3[^>]*>(.*?)</h3>", body, re.S)
        pp = re.search(r"<p[^>]*>(.*?)</p>", body, re.S)
        dd = re.search(r'<div class="job__date">.*?<span>([^<]+)</span>', body, re.S)
        title = strip_tags(tt.group(1)) if tt else ""
        short = strip_tags(pp.group(1)) if pp else ""
        date = strip_tags(dd.group(1)) if dd else ""
        text = ""
        try:
            dh = fetch_url("https://kopeechka.by" + href)
            text = extract_kop_detail(dh, title)
        except Exception:
            text = short
        full_href = "https://kopeechka.by" + href
        promos.append({
            "id": href.rsplit("/", 1)[-1],
            "title": title,
            "date": date,
            "short": short,
            "text": text,
            "image": ("https://kopeechka.by" + img.group(1)) if img and img.group(1).startswith("/") else (img.group(1) if img else None),
            "href": full_href,
        })
    prev_promos = prev_kop.get("promos") or []
    if not promos and prev_promos:
        log(f"      Копеечка: на странице 0 акций (получено {len(h)} символов: {h[:80]!r}); оставляю прошлые: {len(prev_promos)}")
        promos = prev_promos
    return {"source": KOP_PROMO_URL, "leaflet": leaflet, "promos": promos}


def fetch_sosedi(prev_sos):
    """Акции, купоны и акционный каталог сети «Соседи» (sosedi.by: data-initial + getListProducts.php)."""
    out = {"source": "https://sosedi.by/stock/", "stock": [], "coupons": [], "catalog": {"menus": [], "products": []}}
    sh = fetch_url(SOS_STOCK_URL)
    sd = sos_initial(sh, "Stock") or {}
    type_titles = {x.get("name"): x.get("title") for x in (sd.get("listSelect") or [])}
    stock_items = sd.get("items") or []
    for it in stock_items:
        t = it.get("type") or "other"
        img = it.get("img") or ""
        href = it.get("href") or ""
        out["stock"].append({
            "id": href.rstrip("/").rsplit("/", 1)[-1] if href else (it.get("title") or "")[:40],
            "title": it.get("title") or "",
            "text": strip_tags(it.get("text") or ""),
            "type": t,
            "typeTitle": type_titles.get(t) or "Акция",
            "typeColor": it.get("typeColor"),
            "dates": it.get("dates") or "",
            "img": (SOS_BASE + img) if img.startswith("/") else img,
            "href": (SOS_BASE + href) if href.startswith("/") else href,
            "isold": bool(it.get("isold")),
        })
    # купоны: тянем карточки целиком (текст, постер, список предложений)
    for it in stock_items:
        if it.get("type") != "kupony":
            continue
        href = it.get("href") or ""
        page = {}
        try:
            dh = fetch_url(SOS_BASE + href)
            page = sos_initial(dh, "StockCard") or {}
        except Exception:
            page = {}
        text = html_paragraphs(page.get("textAfter") or "")
        pic = page.get("picture") or it.get("img") or ""
        btn = page.get("btn") or {}
        out["coupons"].append({
            "id": href.rstrip("/").rsplit("/", 1)[-1],
            "title": page.get("title") or it.get("title") or "",
            "dates": page.get("dates") or it.get("dates") or "",
            "isold": bool(it.get("isold")),
            "before": strip_tags(page.get("textBefore") or ""),
            "text": text,
            "offers": parse_offers(text),
            "img": (SOS_BASE + pic) if pic.startswith("/") else pic,
            "btnText": btn.get("text") or "",
            "btnLink": btn.get("link") or "",
            "href": SOS_BASE + href,
        })
    # акционный каталог
    base_body = {"selected": {"name": "all", "title": "Все"}, "selectedCategory": {"name": "all", "title": "Все категории"},
                 "selectedMenu": {"name": "all", "title": "Все"}, "paginationItem": 1, "filter": "", "searchItems": [],
                 "selectedBrand": {"name": "all", "title": "Все"}}
    menu_titles = {"63389": "Особая цена", "15572": "Купилка", "63439": "2 по 1", "72142": "Вот это цены!", "65158": "Купи больше с картой"}
    products = {}
    try:
        page = 1
        while page <= 40:
            body = dict(base_body)
            body["paginationItem"] = page
            j = curl_post_json(SOS_PRODUCTS_API, body)
            grp = [x for g in (j.get("items") or []) for x in g]
            for it in grp:
                products[it.get("id")] = it
            if not grp:
                break
            pg_total = int(j.get("pages") or 1)
            # предохранитель: если сервер вдруг отдал pages=1 на первой странице (12 товаров), всё равно проверим вторую
            if page >= pg_total and not (page == 1 and len(grp) >= 10 and pg_total <= 1):
                break
            page += 1
            time.sleep(0.05)
    except Exception as e:  # noqa
        log(f"      Соседи: каталог не загрузился ({e})")
        if prev_sos:
            out["catalog"] = prev_sos.get("catalog") or out["catalog"]
    cat_items = []
    seen_menus = []
    for pid, it in products.items():
        ts = str(it.get("typeSale") or "")
        menu_title = it.get("textSale") or menu_titles.get(ts) or "Акция"
        if ts and ts not in seen_menus:
            seen_menus.append(ts)
        src = it.get("src") or ""
        href = it.get("href") or ""
        cat_items.append({
            "id": pid,
            "title": it.get("title") or "",
            "price": float(it.get("price") or 0),
            "priceBack": float(it.get("priceBack")) if it.get("priceBack") else None,
            "sale": it.get("sale") or 0,
            "menu": ts,
            "menuTitle": menu_title,
            "img": (SOS_BASE + src) if src.startswith("/") else src,
            "href": (SOS_BASE + href) if href.startswith("/") else href,
            "note": strip_tags((it.get("list") or [""])[0]),
        })
    if cat_items:
        out["catalog"] = {
            "menus": [{"id": "all", "title": "Все"}] + [{"id": m, "title": menu_titles.get(m, "Акция")} for m in seen_menus if m],
            "products": cat_items,
        }
    return out


# ------------------------------------------------------------------ previous data
def load_prev_data():
    """Читаем прошлый data/catalog.js целиком (dict) или {}."""
    if not os.path.isfile(DATA_FILE):
        return {}
    try:
        txt = open(DATA_FILE, encoding="utf-8").read()
        m = re.search(r"window\.GROSHYK_DATA\s*=\s*(\{.*\})\s*;?\s*$", txt, re.S)
        return json.loads(m.group(1)) if m else {}
    except Exception:
        return {}


def load_prev():
    """Читаем прошлый data/catalog.js -> dict товаров по id."""
    data = load_prev_data()
    if not data:
        return {}
    try:
        return {str(p["id"]): p for p in data.get("products", [])}
    except Exception as e:
        log(f"  предупреждение: не удалось прочитать прошлый каталог ({e})")
        return {}


def load_cache():
    if os.path.isfile(CACHE_FILE):
        try:
            return json.load(open(CACHE_FILE, encoding="utf-8"))
        except Exception:
            pass
    return {}


def save_json_atomic(path, text):
    os.makedirs(os.path.dirname(path), exist_ok=True)
    tmp = path + ".tmp"
    with open(tmp, "w", encoding="utf-8", newline="\n") as f:
        f.write(text)
    os.replace(tmp, path)


def refresh_partners(prev_partners, now):
    """Обновляет блок partners (Копеечка + Соседи); при сбое оставляет прошлые данные."""
    partners = {"updatedAt": now.isoformat(timespec="seconds")}
    try:
        partners["kopeechka"] = fetch_kopeechka(prev_partners.get("kopeechka"))
        k = partners["kopeechka"]
        log(f"      Копеечка: акций {len(k['promos'])}, страниц листовки {len(k['leaflet']['pages'])}; {k['leaflet'].get('period') or ''}")
    except Exception as e:  # noqa
        partners["kopeechka"] = prev_partners.get("kopeechka") or {"promos": [], "leaflet": {"pages": []}}
        log(f"      Копеечка: не удалось обновить ({e}); оставляю прошлое")
    try:
        partners["sosedi"] = fetch_sosedi(prev_partners.get("sosedi"))
        s = partners["sosedi"]
        log(f"      Соседи: акций {len(s['stock'])}, купонов {len(s['coupons'])}, товаров в акционном каталоге {len(s['catalog']['products'])}")
    except Exception as e:  # noqa
        partners["sosedi"] = prev_partners.get("sosedi") or {"stock": [], "coupons": [], "catalog": {"menus": [], "products": []}}
        log(f"      Соседи: не удалось обновить ({e}); оставляю прошлое")
    return partners


def partners_summary_lines(partners):
    ps = partners.get("sosedi", {})
    pk = partners.get("kopeechka", {})
    return [
        f"  Копеечка:           акций {len(pk.get('promos') or [])}, страниц листовки {len((pk.get('leaflet') or {}).get('pages') or [])}",
        f"  Соседи:             акций {len(ps.get('stock') or [])}, купонов {len(ps.get('coupons') or [])}, товаров в акц. каталоге {len((ps.get('catalog') or {}).get('products') or [])}",
    ]


# ------------------------------------------------------------------ main sync
def main():
    args = set(sys.argv[1:])
    full_details = "--full" in args
    no_details = "--no-details" in args
    partners_only = "--partners" in args
    t_start = time.time()
    now = dt.datetime.now().astimezone()
    log("=" * 62)
    log("ГРОШЫК · обновление каталога")
    log("Магазин: " + STORE["address"])
    log("=" * 62)

    if partners_only:
        log("[акции] Копеечка и Соседи (--partners)…")
        prev_data = load_prev_data()
        if not prev_data:
            log("ОШИБКА: прошлый data/catalog.js не найден или не читается — сначала запусти полную синхронизацию.")
            sys.exit(1)
        prev_data["partners"] = refresh_partners(load_prev_partners(), now)
        save_kop_cache(prev_data["partners"].get("kopeechka") or {})
        js = "window.GROSHYK_DATA = " + json.dumps(prev_data, ensure_ascii=False, separators=(",", ":")) + ";\n"
        save_json_atomic(DATA_FILE, js)
        log("")
        log("ГОТОВО (только акции):")
        for line in partners_summary_lines(prev_data["partners"]):
            log(line)
        log(f"  файл:               {DATA_FILE}  ({len(js) / 1024:.0f} КБ)")
        log(f"  время:              {time.time() - t_start:.0f} c")
        log("Открой index.html и нажми F5.")
        return

    # 1. категории
    log("[1/6] Категории…")
    cats_tbl = curl_call("SmartApp.CategoryTreeGet", {})
    top_cats = [(int(c["Id"]), c["Title"]) for c in cats_tbl if "Id" in c and "Title" in c]
    log(f"      категорий: {len(top_cats)}")

    # 2. список товаров
    log("[2/6] Товары по категориям (это ~1–2 минуты)…")
    products_raw = {}
    for cid, ctitle in top_cats:
        page = 1
        got = 0
        while True:
            tbl = curl_call("SmartApp.ProductListGet", {"ProductsPerPage": 50, "PageNumber": page, "CategoryId": cid})
            t = tbl[0]
            prods = t.get("Products") or []
            for p in prods:
                pid = int(p["ProductId"])
                p["_catId"] = cid
                p["_catTitle"] = ctitle
                products_raw[pid] = p
            got += len(prods)
            if not t.get("HasNextPage") or not prods:
                break
            page += 1
            time.sleep(0.05)
        log(f"      {ctitle[:48]:<48} {got:>4}")
    log(f"      всего товаров: {len(products_raw)}")

    # 3. детали (кэш + догрузка)
    prev = load_prev()
    cache = load_cache()
    cache_dirty = False
    to_fetch = []
    if not no_details:
        log("[3/6] Детали товаров (бренд, описание, старая цена)…")
        for pid, p in products_raw.items():
            key = str(pid)
            c = cache.get(key)
            need = full_details or c is None
            if not need and c.get("listPrice") is not None and abs(c["listPrice"] - float(p.get("Price") or 0)) > 0.004:
                need = True  # цена изменилась — перечитаем обычную цену/скидку
            if not need and "changeQty" not in c:
                need = True  # старый формат кэша — догрузим признак весового товара
            if need:
                to_fetch.append(pid)
        log(f"      в кэше: {len(cache)}; нужно загрузить: {len(to_fetch)}")
        if to_fetch:
            def fetch_one(pid):
                for attempt in range(2):
                    try:
                        tbl = curl_call("SmartApp.GetProductPage", {"ProductId": pid}, timeout=30, retries=2)
                        d = parse_details(tbl)
                        d["fetchedAt"] = now.isoformat(timespec="seconds")
                        d["listPrice"] = round(float(products_raw[pid].get("Price") or 0), 2)
                        return str(pid), d, None
                    except Exception as e:  # noqa
                        err = str(e)
                        time.sleep(0.3)
                return str(pid), None, err
            done = 0
            with futures.ThreadPoolExecutor(max_workers=6) as ex:
                for key, d, err in ex.map(fetch_one, to_fetch):
                    done += 1
                    if d is not None:
                        cache[key] = d
                        cache_dirty = True
                    if done % 250 == 0:
                        log(f"      детали: {done}/{len(to_fetch)}")
                        if cache_dirty:
                            save_json_atomic(CACHE_FILE, json.dumps(cache, ensure_ascii=False, separators=(",", ":")))
                            cache_dirty = False
            log(f"      детали загружены: {done}")
    else:
        log("[3/6] Детали пропущены (--no-details)")

    if cache_dirty:
        save_json_atomic(CACHE_FILE, json.dumps(cache, ensure_ascii=False, separators=(",", ":")))

    # 4. сборка нормализованного каталога
    log("[4/6] Сборка каталога…")
    out_products = []
    moved_down = moved_up = 0
    new_count = 0
    # порядок как в приложении: категории сверху вниз, внутри — как отдаёт API
    for idx, (pid, p) in enumerate(products_raw.items()):
        key = str(pid)
        title = (p.get("Title") or "").strip()
        price = round(float(p.get("Price") or 0), 2)
        if price <= 0 or not title:
            continue
        raw_cat = p.get("Categories") or []
        cat_id = p.get("_catId")
        ctitle = p.get("_catTitle") or ""
        sub = ""
        if raw_cat:
            cat_id = int(raw_cat[0].get("Id") or cat_id)
            ctitle = raw_cat[0].get("Title") or ctitle
            children = raw_cat[0].get("ChildCategory") or []
            if children:
                sub = (children[0].get("Title") or "").strip()
        weight_g = parse_weight_g(title, cat_id)
        pack_pcs = parse_pcs(title)
        det = cache.get(key) or {}
        cq = det.get("changeQty")
        # весовой товар: приложение помечает его EnableChangeQuantity=0 (нельзя менять количество),
        # либо в названии явно «вес.» / «1 кг» в весовых категориях
        if WEIGHT_MARK.search(title):
            weighted = True
        elif cq == 0 and pack_pcs is None and (weight_g == 1000 or (weight_g is None and cat_id in WEIGHTED_CATS)):
            weighted = True
        elif cq is None and is_weighted(title, cat_id, weight_g):
            weighted = True
        else:
            weighted = False
        unit = "kg" if weighted else "pcs"
        if unit == "kg":
            pack_pcs = None
            price_per_kg = price
            # для весовых вес — 1000 г (цена за кг)
            weight_g = 1000
        else:
            price_per_kg = round(price / (weight_g / 1000.0), 4) if weight_g else None

        regular = det.get("regular")
        old_price = None
        discount_pct = 0
        if isinstance(regular, (int, float)) and regular > price + 0.004:
            old_price = round(float(regular), 2)
            discount_pct = int(round((1 - price / old_price) * 100))
        # «акцией» считаем заметную скидку (>= 20%): в приложении обычная цена зачёркнута
        # почти у всех товаров, и бейдж на 90% карточек превращается в шум
        promo = old_price is not None and discount_pct >= 20
        prev_p = prev.get(key)
        was_price = None
        if prev_p and isinstance(prev_p.get("price"), (int, float)):
            pp = float(prev_p["price"])
            if abs(pp - price) > 0.004:
                was_price = round(pp, 2)
        elif prev:
            new_count += 1
        if was_price is not None:
            if was_price > price:
                moved_down += 1
            else:
                moved_up += 1

        out_products.append({
            "id": key,
            "name": title,
            "brand": det.get("brand") or "",
            "category": ctitle.strip(),
            "subcategory": sub,
            "price": price,
            "oldPrice": old_price,
            "discountPct": discount_pct,
            "unit": unit,
            "weightG": weight_g,
            "packPcs": pack_pcs,
            "pricePerKg": price_per_kg,
            "image": det.get("image") or bump_image_url(p.get("ImageUrl")),
            "description": det.get("description") or "",
            "rating": p.get("ProductRating"),
            "promo": promo,
            "wasPrice": was_price,
            "popular": idx,
        })

    # категории — в порядке исходного дерева, но только непустые
    used_cats = {p["category"] for p in out_products}
    categories = [t for _, t in top_cats if t in used_cats]
    # если что-то осталось с другим названием — добавим
    for p in out_products:
        if p["category"] not in categories:
            categories.append(p["category"])

    # 5. купоны со страницы groshyk.by/coupon/
    log("[5/6] Купоны с сайта groshyk.by/coupon/…")
    out_by_id = {p["id"]: p for p in out_products}
    try:
        cpage = fetch_url(COUPON_URL)
        cparsed = parse_coupons_page(cpage)
        cp_items = []
        for ci in cparsed["items"]:
            matched = None
            for code in ci["codes"]:
                if code in out_by_id:
                    matched = out_by_id[code]
                    break
            item = {
                "id": "cp-" + ci["codes"][0],
                "codes": ci["codes"],
                "productId": matched["id"] if matched else None,
                "title": ci["title"],
                "discountPct": ci["discountPct"],
                "price": ci["price"],
                "oldPrice": ci["oldPrice"],
                "image": ci["image"],
                "weightG": matched["weightG"] if matched else parse_weight_g(ci["title"], None),
                "catalogTitle": matched["name"] if matched else None,
                "catalogPrice": matched["price"] if matched else None,
            }
            cp_items.append(item)
        prev_coupons = load_prev_coupons() or {}
        prev_items = prev_coupons.get("items") or []
        if not cp_items and prev_items:
            # страница отдала заглушку/пустой шаблон (бывает с зарубежных IP) — не затираем прошлые купоны
            coupons = prev_coupons
            log(f"      на странице 0 купонов (получено {len(cpage)} символов: {cpage[:90]!r}); оставляю прошлые: {len(prev_items)}")
        else:
            coupons = {
                "updatedAt": now.isoformat(timespec="seconds"),
                "source": COUPON_URL,
                "periodRaw": cparsed["periodRaw"],
                "period": cparsed["period"],
                "items": cp_items,
            }
            log(f"      купонов: {len(cp_items)}; из них есть в каталоге: {sum(1 for x in cp_items if x['productId'])}")
            if cparsed["period"]:
                log(f"      период (как на сайте): {cparsed['period']}")
    except Exception as e:  # noqa
        coupons = load_prev_coupons() or {"updatedAt": None, "source": COUPON_URL, "period": "", "periodRaw": "", "items": []}
        log(f"      НЕ УДАЛОСЬ обновить купоны ({e}); оставляю прошлые: {len(coupons.get('items') or [])}")
    save_coupons_cache(coupons)

    # 6. акции Копеечки и Соседей
    log("[6/6] Акции Копеечки и Соседей…")
    partners = refresh_partners(load_prev_partners(), now)
    save_kop_cache(partners.get("kopeechka") or {})

    data = {
        "meta": {
            "generatedAt": now.isoformat(timespec="seconds"),
            "store": STORE,
            "source": "приложение «Мой Грошык» (SmartApp API)",
            "count": len(out_products),
            "promoCount": sum(1 for x in out_products if x["promo"]),
            "kgCount": sum(1 for x in out_products if x["unit"] == "kg"),
            "couponCount": len(coupons.get("items") or []),
            "changes": {"down": moved_down, "up": moved_up, "new": new_count},
        },
        "categories": categories,
        "products": out_products,
        "coupons": coupons,
        "partners": partners,
    }
    js = "window.GROSHYK_DATA = " + json.dumps(data, ensure_ascii=False, separators=(",", ":")) + ";\n"
    save_json_atomic(DATA_FILE, js)

    log("")
    log("ГОТОВО:")
    log(f"  товаров:            {len(out_products)}")
    log(f"  категорий:          {len(categories)}")
    log(f"  по акции:           {data['meta']['promoCount']}")
    log(f"  весовых (за кг):    {data['meta']['kgCount']}")
    log(f"  купонов:            {len(coupons.get('items') or [])} (в каталоге: {sum(1 for x in (coupons.get('items') or []) if x.get('productId'))})")
    for line in partners_summary_lines(partners):
        log(line)
    log(f"  подешевели:         {moved_down}   подорожали: {moved_up}   новых: {new_count}")
    log(f"  файл:               {DATA_FILE}  ({len(js) / 1024:.0f} КБ)")
    log(f"  время:              {time.time() - t_start:.0f} c")
    log("Открой index.html и нажми F5.")


if __name__ == "__main__":
    try:
        main()
    except Exception as e:  # noqa
        log("ОШИБКА: " + str(e))
        sys.exit(1)
