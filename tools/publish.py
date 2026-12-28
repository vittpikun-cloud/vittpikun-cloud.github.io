# -*- coding: utf-8 -*-
"""
Публикация сайта «Грошык» на Cloudflare Pages (Direct Upload через REST API, без Node и wrangler).
Работает на стандартной библиотеке Python + curl.exe (Windows) / curl (Linux).

Настройка: файл tools/publish_config.json
    {
      "account_id": "<Account ID из Cloudflare>",
      "api_token": "<API-токен с правом Account → Cloudflare Pages: Edit>",
      "project_name": "groshyk-gomel",
      "branch": "main",
      "site_url": "https://groshyk-gomel.pages.dev"
    }
Переменные окружения CF_ACCOUNT_ID, CF_API_TOKEN, CF_PAGES_PROJECT перекрывают файл
(так работает GitHub Actions: секреты не хранятся в репозитории).

Запуск:  python tools/publish.py            — синк уже прошёл, публикуем сайт
         python tools/publish.py --dry-run  — показать, что и сколько будет загружено, без сети
         python tools/publish.py --trigger AUTO|MANUAL|CLOUD — пометка в status.json
"""
import datetime as dt
import hashlib
import json
import os
import re
import subprocess
import sys
import time
import uuid

try:
    sys.stdout.reconfigure(encoding="utf-8", errors="replace")
    sys.stderr.reconfigure(encoding="utf-8", errors="replace")
except Exception:  # noqa
    pass

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
TOOLS = os.path.join(ROOT, "tools")
DATA_FILE = os.path.join(ROOT, "data", "catalog.js")
STATUS_FILE = os.path.join(ROOT, "data", "status.json")
CONFIG_FILE = os.path.join(TOOLS, "publish_config.json")
LAST_PUBLISH_FILE = os.path.join(TOOLS, "last_publish.json")

API_BASE = "https://api.cloudflare.com/client/v4"
CURL = "curl.exe" if os.name == "nt" else "curl"

# что попадает на сайт: только эти верхнеуровневые элементы (tools/, README, *.bat на хостинг не уходят)
INCLUDE_TOP = {"index.html", "manifest.json", "icons", "assets", "data"}
SPECIAL_FILES = ("_headers", "_redirects")
MAX_FILE_BYTES = 25 * 1024 * 1024
MAX_FILES = 20000
UPLOAD_BUCKET_BYTES = 18 * 1024 * 1024  # сырой размер файлов в одном запросе (base64 растёт на ~33%)

CONTENT_TYPES = {
    ".html": "text/html; charset=utf-8",
    ".css": "text/css; charset=utf-8",
    ".js": "application/javascript; charset=utf-8",
    ".json": "application/json; charset=utf-8",
    ".png": "image/png",
    ".jpg": "image/jpeg",
    ".jpeg": "image/jpeg",
    ".svg": "image/svg+xml",
    ".ico": "image/x-icon",
    ".txt": "text/plain; charset=utf-8",
    ".webmanifest": "application/manifest+json; charset=utf-8",
}


def log(msg=""):
    print(msg, flush=True)


def die(msg, code=1):
    log("ОШИБКА: " + msg)
    sys.exit(code)


# ------------------------------------------------------------------ конфиг
def load_config(required=True):
    cfg = {}
    if os.path.isfile(CONFIG_FILE):
        try:
            cfg = json.load(open(CONFIG_FILE, encoding="utf-8"))
        except Exception as e:  # noqa
            die(f"не читается {CONFIG_FILE}: {e}")
    env_map = {
        "account_id": os.environ.get("CF_ACCOUNT_ID"),
        "api_token": os.environ.get("CF_API_TOKEN"),
        "project_name": os.environ.get("CF_PAGES_PROJECT"),
        "branch": os.environ.get("CF_PAGES_BRANCH"),
    }
    for k, v in env_map.items():
        if v:
            cfg[k] = v.strip()
    cfg.setdefault("project_name", "groshyk-gomel")
    cfg.setdefault("branch", "main")
    cfg.setdefault("site_url", f"https://{cfg['project_name']}.pages.dev")
    if required and (not cfg.get("account_id") or not cfg.get("api_token")):
        die(
            "нет доступа к Cloudflare. Создай файл tools/publish_config.json:\n"
            '  {"account_id": "…", "api_token": "…", "project_name": "groshyk-gomel"}\n'
            "Токен: dash.cloudflare.com → My Profile → API Tokens → Create Custom Token →\n"
            "  разрешение Account → Cloudflare Pages → Edit. Account ID — на главной Cloudflare.\n"
            "Либо запусти на сайте локальный сервер (start_server.bat) — он покажет подсказку.",
            2,
        )
    return cfg


# ------------------------------------------------------------------ файлы сайта
def collect_files():
    """[(rel_path, abs_path, size, md5hex, content_type)] для публикации."""
    out = []
    for top in sorted(INCLUDE_TOP):
        p = os.path.join(ROOT, top)
        if os.path.isfile(p):
            out.append(p)
        elif os.path.isdir(p):
            for dirpath, dirnames, filenames in os.walk(p):
                dirnames[:] = sorted(d for d in dirnames if not d.startswith(".") and d != "__pycache__")
                for fn in sorted(filenames):
                    if fn.startswith(".") or fn.endswith(".tmp"):
                        continue
                    out.append(os.path.join(dirpath, fn))
    for sp in SPECIAL_FILES:
        p = os.path.join(ROOT, sp)
        if os.path.isfile(p):
            out.append(p)
    files = []
    for p in out:
        rel = os.path.relpath(p, ROOT).replace("\\", "/")
        data = open(p, "rb").read()
        ext = os.path.splitext(rel)[1].lower()
        ctype = CONTENT_TYPES.get(ext, "application/octet-stream")
        if rel == "manifest.json":
            ctype = "application/manifest+json; charset=utf-8"
        files.append({
            "rel": rel,
            "abs": p,
            "size": len(data),
            "hash": hashlib.md5(data).hexdigest(),  # 32 hex — формат ключа ассета в Pages API
            "ctype": ctype,
            "data": data,
        })
    return files


# ------------------------------------------------------------------ status.json
def load_catalog_data():
    if not os.path.isfile(DATA_FILE):
        return {}
    txt = open(DATA_FILE, encoding="utf-8").read()
    m = re.search(r"window\.GROSHYK_DATA\s*=\s*(\{.*\})\s*;?\s*$", txt, re.S)
    if not m:
        return {}
    try:
        return json.loads(m.group(1))
    except Exception:
        return {}


def build_status(trigger, cfg=None):
    cfg = cfg or {}
    data = load_catalog_data()
    meta = data.get("meta") or {}
    partners = data.get("partners") or {}
    kop = partners.get("kopeechka") or {}
    sos = partners.get("sosedi") or {}
    now = dt.datetime.now().astimezone()
    return {
        "version": now.strftime("%Y%m%d%H%M%S"),
        "publishedAt": now.isoformat(timespec="seconds"),
        "syncedAt": meta.get("generatedAt"),
        "partnersUpdatedAt": partners.get("updatedAt"),
        "trigger": trigger,
        "origin": "cloud" if os.environ.get("GITHUB_ACTIONS") else "pc",
        "siteUrl": cfg.get("site_url") or "https://groshyk-gomel.pages.dev",
        "counts": {
            "products": meta.get("count") or len(data.get("products") or []),
            "categories": len(data.get("categories") or []),
            "promoProducts": meta.get("promoCount") or 0,
            "coupons": meta.get("couponCount") or len((data.get("coupons") or {}).get("items") or []),
            "kopPromos": len(kop.get("promos") or []),
            "kopLeafletPages": len((kop.get("leaflet") or {}).get("pages") or []),
            "sosediStock": len(sos.get("stock") or []),
            "sosediCoupons": len(sos.get("coupons") or []),
            "sosediCatalog": len((sos.get("catalog") or {}).get("products") or []),
        },
        "changes": meta.get("changes") or {},
    }


def write_status_file(trigger, cfg=None):
    st = build_status(trigger, cfg)
    os.makedirs(os.path.dirname(STATUS_FILE), exist_ok=True)
    tmp = STATUS_FILE + ".tmp"
    with open(tmp, "w", encoding="utf-8", newline="\n") as f:
        json.dump(st, f, ensure_ascii=False, separators=(",", ":"))
    os.replace(tmp, STATUS_FILE)
    return st


def write_last_publish(payload):
    os.makedirs(TOOLS, exist_ok=True)
    tmp = LAST_PUBLISH_FILE + ".tmp"
    with open(tmp, "w", encoding="utf-8", newline="\n") as f:
        json.dump(payload, f, ensure_ascii=False, indent=1)
    os.replace(tmp, LAST_PUBLISH_FILE)


# ------------------------------------------------------------------ HTTP (curl)
def curl_raw(method, url, headers=None, data=None, timeout=180):
    cmd = [CURL, "-s", "-S", "--max-time", str(timeout), "-X", method, url]
    for h in headers or []:
        cmd += ["-H", h]
    if data is not None:
        cmd += ["--data-binary", "@-"]
    p = subprocess.run(cmd, input=data, stdout=subprocess.PIPE, stderr=subprocess.PIPE)
    return p.stdout, p.stderr.decode("utf-8", "replace").strip()


def cf_request(method, url, headers=None, json_body=None, data=None, ctype=None, timeout=180, retries=3):
    """Запрос к API; возвращает (ok, result, errors, http_hint)."""
    hdrs = list(headers or [])
    payload = data
    if json_body is not None:
        payload = json.dumps(json_body, ensure_ascii=False).encode("utf-8")
        hdrs.append("Content-Type: application/json")
    elif ctype:
        hdrs.append("Content-Type: " + ctype)
    last = "нет ответа"
    for attempt in range(retries):
        raw, err = curl_raw(method, url, hdrs, payload, timeout=timeout)
        txt = raw.decode("utf-8", "replace").strip()
        if not txt:
            last = err or "пустой ответ"
            time.sleep(1.2 * (attempt + 1))
            continue
        try:
            j = json.loads(txt)
        except Exception:
            last = f"не JSON: {txt[:200]}"
            time.sleep(1.2 * (attempt + 1))
            continue
        if j.get("success"):
            return True, j.get("result"), [], ""
        errs = j.get("errors") or []
        msg = "; ".join(f"{e.get('code')}: {e.get('message')}" for e in errs if isinstance(e, dict)) or txt[:200]
        codes = [e.get("code") for e in errs if isinstance(e, dict)]
        if any(c in (8000007, 10000, 8000000) for c in codes) and attempt < retries - 1:
            last = msg
            time.sleep(1.5 * (attempt + 1))
            continue
        return False, None, errs, msg
    return False, None, [], last


# ------------------------------------------------------------------ публикация
def api_headers(cfg):
    return ["Authorization: Bearer " + cfg["api_token"]]


def ensure_project(cfg):
    acc, proj = cfg["account_id"], cfg["project_name"]
    ok, res, errs, msg = cf_request("GET", f"{API_BASE}/accounts/{acc}/pages/projects/{proj}", api_headers(cfg))
    if ok:
        return res
    codes = [e.get("code") for e in (errs or []) if isinstance(e, dict)]
    if 8000007 in codes:  # проекта ещё нет — создаём
        log(f"      проекта «{proj}» нет — создаю…")
        ok, res, errs, msg = cf_request(
            "POST", f"{API_BASE}/accounts/{acc}/pages/projects", api_headers(cfg),
            json_body={"name": proj, "production_branch": cfg["branch"]},
        )
        if not ok:
            raise RuntimeError("не удалось создать проект Pages: " + msg)
        return res
    raise RuntimeError("не удалось прочитать проект Pages: " + msg)


def upload_assets(cfg, files, jwt):
    """check-missing → upload недостающих батчами → upsert-hashes. Возвращает число загруженных файлов."""
    unique = {}
    for f in files:
        unique.setdefault(f["hash"], f)
    all_hashes = list(unique.keys())
    auth = ["Authorization: Bearer " + jwt]

    ok, missing, errs, msg = cf_request("POST", f"{API_BASE}/pages/assets/check-missing", auth, json_body={"hashes": all_hashes})
    if not ok:
        # не критично: если check-missing недоступен — грузим всё
        log(f"      check-missing не ответил ({msg}); загружаю все файлы заново")
        missing = all_hashes
    missing_set = set(missing or [])
    to_upload = [f for f in unique.values() if f["hash"] in missing_set]
    to_upload.sort(key=lambda f: -f["size"])
    skipped = len(unique) - len(to_upload)
    log(f"      файлов: {len(files)} (уникальных {len(unique)}), уже на CDN: {skipped}, к загрузке: {len(to_upload)}")

    # упаковка в корзины ограниченного размера
    buckets = []
    cur, cur_size = [], 0
    for f in to_upload:
        if cur and cur_size + f["size"] > UPLOAD_BUCKET_BYTES:
            buckets.append(cur)
            cur, cur_size = [], 0
        cur.append(f)
        cur_size += f["size"]
    if cur:
        buckets.append(cur)

    uploaded = 0
    for bi, bucket in enumerate(buckets, 1):
        import base64
        payload = [
            {
                "key": f["hash"],
                "value": base64.b64encode(f["data"]).decode("ascii"),
                "metadata": {"contentType": f["ctype"]},
                "base64": True,
            }
            for f in bucket
        ]
        mb = sum(f["size"] for f in bucket) / 1048576
        log(f"      загрузка {bi}/{len(buckets)}: {len(bucket)} файл(ов), {mb:.1f} МБ…")
        ok, res, errs, msg = cf_request("POST", f"{API_BASE}/pages/assets/upload", auth, json_body=payload, timeout=300)
        if not ok:
            raise RuntimeError("не удалось загрузить файлы: " + msg)
        bad = (res or {}).get("unsuccessful_keys") or []
        if bad:
            raise RuntimeError(f"Cloudflare не принял {len(bad)} файл(ов): {bad[:3]}")
        uploaded += len(bucket)

    # регистрируем хэши, чтобы в следующий раз не грузить их заново
    ok, _, _, msg = cf_request("POST", f"{API_BASE}/pages/assets/upsert-hashes", auth, json_body={"hashes": all_hashes})
    if not ok:
        log(f"      предупреждение: upsert-hashes не сработал ({msg}); на скорость следующей загрузки это не влияет критично")
    return uploaded, skipped


def build_multipart(fields, file_fields):
    boundary = "----GroshykBoundary" + uuid.uuid4().hex
    chunks = []
    for name, value in fields:
        chunks.append(
            (f"--{boundary}\r\nContent-Disposition: form-data; name=\"{name}\"\r\n\r\n{value}\r\n").encode("utf-8")
        )
    for name, filename, content, ctype in file_fields:
        head = (
            f"--{boundary}\r\nContent-Disposition: form-data; name=\"{name}\"; filename=\"{filename}\"\r\n"
            f"Content-Type: {ctype}\r\n\r\n"
        ).encode("utf-8")
        chunks.append(head + content + b"\r\n")
    chunks.append(f"--{boundary}--\r\n".encode("utf-8"))
    return b"".join(chunks), f"multipart/form-data; boundary={boundary}"


def create_deployment(cfg, files, trigger):
    acc, proj = cfg["account_id"], cfg["project_name"]
    manifest = {}
    for f in files:
        if f["rel"] in SPECIAL_FILES:
            continue
        manifest["/" + f["rel"]] = f["hash"]
    fields = [
        ("manifest", json.dumps(manifest, ensure_ascii=True, separators=(",", ":"))),
        ("branch", cfg["branch"]),
        ("commit_message", f"groshyk publish: {trigger} {dt.datetime.now().strftime('%Y-%m-%d %H:%M')}".encode("ascii", "replace").decode("ascii")),
    ]
    file_fields = []
    for sp in SPECIAL_FILES:
        p = os.path.join(ROOT, sp)
        if os.path.isfile(p):
            file_fields.append((sp, sp, open(p, "rb").read(), "text/plain; charset=utf-8"))
    body, ctype = build_multipart(fields, file_fields)
    url = f"{API_BASE}/accounts/{acc}/pages/projects/{proj}/deployments"
    ok, res, errs, msg = cf_request("POST", url, api_headers(cfg), data=body, ctype=ctype, timeout=180, retries=2)
    if not ok:
        raise RuntimeError("не удалось создать деплой: " + msg)
    return res


def wait_deployment(cfg, dep_id):
    acc, proj = cfg["account_id"], cfg["project_name"]
    url = f"{API_BASE}/accounts/{acc}/pages/projects/{proj}/deployments/{dep_id}"
    stage = None
    for attempt in range(20):
        time.sleep(min(1 + attempt, 4))
        ok, res, _, msg = cf_request("GET", url, api_headers(cfg))
        if not ok:
            continue
        stage = res.get("latest_stage") or {}
        if stage.get("name") == "deploy" and stage.get("status") in ("success", "failure"):
            return res
    return None


def main():
    args = sys.argv[1:]
    dry_run = "--dry-run" in args
    trigger = "MANUAL"
    if "--trigger" in args:
        i = args.index("--trigger")
        if i + 1 < len(args):
            trigger = args[i + 1].strip().upper() or "MANUAL"
    elif os.environ.get("GITHUB_ACTIONS"):
        trigger = "CLOUD"

    log("=" * 62)
    log("ГРОШЫК · публикация на Cloudflare Pages" + ("  (dry-run)" if dry_run else ""))
    log("=" * 62)
    t0 = time.time()

    cfg = load_config(required=not dry_run)
    if dry_run and (not cfg.get("account_id") or not cfg.get("api_token")):
        log(f"  проект: {cfg['project_name']} → {cfg['site_url']}  (учётные данные не заданы — только оценка файлов)")

    if not dry_run:
        status = write_status_file(trigger, cfg)
        log(f"      status.json: версия {status['version']}, товаров {status['counts']['products']}, купонов {status['counts']['coupons']}")
    files = collect_files()
    total = sum(f["size"] for f in files)
    if len(files) > MAX_FILES:
        die(f"файлов {len(files)} > лимита Cloudflare Pages ({MAX_FILES})")
    for f in files:
        if f["size"] > MAX_FILE_BYTES:
            die(f"файл {f['rel']} больше 25 МБ ({f['size'] / 1048576:.1f} МБ)")
    log(f"      к публикации: {len(files)} файлов, {total / 1048576:.2f} МБ")
    if dry_run:
        for f in sorted(files, key=lambda x: -x["size"])[:12]:
            log(f"        {f['size'] / 1024:9.1f} КБ  {f['rel']}")
        log(f"      проект: {cfg['project_name']} → {cfg['site_url']}")
        log("dry-run: ничего не отправлено.")
        return

    log("  [1/5] Проект Pages…")
    project = ensure_project(cfg)
    sub = project.get("subdomain") or f"{cfg['project_name']}.pages.dev"
    log(f"      проект: {project.get('name')} · адрес: https://{sub}")

    log("  [2/5] Токен загрузки…")
    acc, proj = cfg["account_id"], cfg["project_name"]
    ok, res, errs, msg = cf_request("GET", f"{API_BASE}/accounts/{acc}/pages/projects/{proj}/upload-token", api_headers(cfg))
    if not ok or not (res or {}).get("jwt"):
        raise RuntimeError("не удалось получить upload-token: " + msg)
    jwt = res["jwt"]

    log("  [3/5] Загрузка файлов на CDN…")
    uploaded, skipped = upload_assets(cfg, files, jwt)

    log("  [4/5] Создание деплоя…")
    dep = create_deployment(cfg, files, trigger)
    dep_id = dep.get("id")
    log(f"      деплой {dep_id}: {dep.get('url')}")

    log("  [5/5] Ожидание сборки на стороне Cloudflare…")
    final = wait_deployment(cfg, dep_id)
    if final is None:
        raise RuntimeError("не дождались статуса деплоя (проверь в панели Cloudflare)")
    stage = final.get("latest_stage") or {}
    if stage.get("status") != "success":
        raise RuntimeError("деплой завершился ошибкой: " + json.dumps(stage, ensure_ascii=False))
    site_url = cfg["site_url"]
    payload = {
        "ok": True,
        "publishedAt": dt.datetime.now().astimezone().isoformat(timespec="seconds"),
        "deploymentId": dep_id,
        "url": final.get("url") or dep.get("url"),
        "siteUrl": site_url,
        "trigger": trigger,
        "files": len(files),
        "uploaded": uploaded,
        "skipped": skipped,
        "bytes": total,
        "seconds": round(time.time() - t0, 1),
    }
    write_last_publish(payload)
    log("")
    log("ОПУБЛИКОВАНО:")
    log(f"  сайт:       {site_url}")
    log(f"  деплой:     {payload['url']}")
    log(f"  файлы:      {len(files)} (загружено {uploaded}, уже было на CDN {skipped}), {total / 1048576:.2f} МБ")
    log(f"  время:      {payload['seconds']} c")
    log("Открой сайт на телефоне или ПК — обновление уже на CDN.")


if __name__ == "__main__":
    try:
        main()
    except SystemExit:
        raise
    except Exception as e:  # noqa
        try:
            write_last_publish({"ok": False, "at": dt.datetime.now().astimezone().isoformat(timespec="seconds"), "error": str(e)})
        except Exception:  # noqa
            pass
        log("ОШИБКА: " + str(e))
        sys.exit(1)
