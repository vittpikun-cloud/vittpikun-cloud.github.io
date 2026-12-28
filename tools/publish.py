# -*- coding: utf-8 -*-
"""
Публикация сайта «Грошык» на GitHub Pages (плюс запасной вариант — Cloudflare Pages).

Как это работает:
  • GitHub Actions (.github/workflows/sync.yml) каждые 4 часа (и по кнопке) запускает sync.py,
    затем `publish.py --status-only` и `publish.py --stage _site` — готовит папку сайта:
    версионирует data/catalog.js (catalog.<версия>.js) и переписывает ссылки в index.html,
    чтобы новые данные не залипали в кэше GitHub Pages; artifacts/deploy-pages выкладывает _site.
  • С ПК этот же скрипт (без флагов) пишет data/status.json и запускает облачную сборку
    workflow_dispatch через GitHub API (токен из GH_TOKEN/GITHUB_TOKEN или `gh auth token`).
  • `--cloudflare` — необязательный запасной прямой деплой на Cloudflare Pages (Direct Upload).

Настройка: tools/publish_config.json
    {
      "project_name": "groshyk-gomel",
      "branch": "main",
      "site_url": "https://vittpikun-cloud.github.io/",
      "github_repo": "vittpikun-cloud/vittpikun-cloud.github.io",
      "workflow": "sync.yml"
    }

Запуск:
    python tools/publish.py                        — status.json + запуск облачной сборки (с ПК)
    python tools/publish.py --status-only          — только записать data/status.json
    python tools/publish.py --stage _site          — собрать папку для GitHub Pages (в облаке)
    python tools/publish.py --dry-run              — показать, что будет опубликовано
    python tools/publish.py --cloudflare           — прямой деплой на Cloudflare Pages (нужны CF_* ключи)
"""
import base64
import datetime as dt
import hashlib
import json
import os
import re
import shutil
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

NO_WINDOW = getattr(subprocess, "CREATE_NO_WINDOW", 0) if os.name == "nt" else 0  # без мелькающих окон консоли из pythonw

DEFAULT_SITE_URL = "https://vittpikun-cloud.github.io/"
DEFAULT_REPO = "vittpikun-cloud/vittpikun-cloud.github.io"
DEFAULT_WORKFLOW = "sync.yml"

# что попадает на сайт (tools/, README, *.bat, .github на хостинг не уходят)
INCLUDE_TOP = {"index.html", "manifest.json", "icons", "assets", "data"}
SPECIAL_FILES = ("_headers", "_redirects")
MAX_FILE_BYTES = 25 * 1024 * 1024
MAX_FILES = 20000
UPLOAD_BUCKET_BYTES = 18 * 1024 * 1024  # для Cloudflare: сырой размер файлов в одном запросе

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
def load_config():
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
    }
    for k, v in env_map.items():
        if v:
            cfg[k] = v.strip()
    cfg.setdefault("project_name", "groshyk-gomel")
    cfg.setdefault("branch", "main")
    cfg.setdefault("site_url", DEFAULT_SITE_URL)
    cfg.setdefault("github_repo", os.environ.get("GITHUB_REPOSITORY") or DEFAULT_REPO)
    cfg.setdefault("workflow", DEFAULT_WORKFLOW)
    return cfg


# ------------------------------------------------------------------ файлы сайта
def collect_files(with_content=True, only_rel=None):
    """Список файлов сайта. only_rel — ограничить набор (например, без data/status.json до его записи)."""
    paths = []
    for top in sorted(INCLUDE_TOP):
        p = os.path.join(ROOT, top)
        if os.path.isfile(p):
            paths.append(p)
        elif os.path.isdir(p):
            for dirpath, dirnames, filenames in os.walk(p):
                dirnames[:] = sorted(d for d in dirnames if not d.startswith(".") and d != "__pycache__")
                for fn in sorted(filenames):
                    if fn.startswith(".") or fn.endswith(".tmp"):
                        continue
                    paths.append(os.path.join(dirpath, fn))
    if only_rel is None:
        for sp in SPECIAL_FILES:
            p = os.path.join(ROOT, sp)
            if os.path.isfile(p):
                paths.append(p)
    files = []
    for p in paths:
        rel = os.path.relpath(p, ROOT).replace("\\", "/")
        if only_rel is not None and rel not in only_rel:
            continue
        ext = os.path.splitext(rel)[1].lower()
        ctype = CONTENT_TYPES.get(ext, "application/octet-stream")
        if rel == "manifest.json":
            ctype = "application/manifest+json; charset=utf-8"
        entry = {"rel": rel, "abs": p, "size": os.path.getsize(p), "ctype": ctype}
        if with_content:
            data = open(p, "rb").read()
            entry["data"] = data
            entry["hash"] = hashlib.md5(data).hexdigest()
        files.append(entry)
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


def build_status(trigger, cfg):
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
        "siteUrl": cfg.get("site_url") or DEFAULT_SITE_URL,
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


def write_status_file(trigger, cfg):
    st = build_status(trigger, cfg)
    os.makedirs(os.path.dirname(STATUS_FILE), exist_ok=True)
    tmp = STATUS_FILE + ".tmp"
    with open(tmp, "w", encoding="utf-8", newline="\n") as f:
        json.dump(st, f, ensure_ascii=False, separators=(",", ":"))
    os.replace(tmp, STATUS_FILE)
    return st


def write_last_publish(payload):
    try:
        os.makedirs(TOOLS, exist_ok=True)
        tmp = LAST_PUBLISH_FILE + ".tmp"
        with open(tmp, "w", encoding="utf-8", newline="\n") as f:
            json.dump(payload, f, ensure_ascii=False, indent=1)
        os.replace(tmp, LAST_PUBLISH_FILE)
    except OSError:
        pass


# ------------------------------------------------------------------ staging для GitHub Pages
def prepare_stage(stage_dir, status):
    """Собирает папку для выкладки: catalog.js версионируется, ссылки в index.html обновляются."""
    version = status["version"]
    if os.path.isdir(stage_dir):
        shutil.rmtree(stage_dir)
    os.makedirs(stage_dir, exist_ok=True)
    files = collect_files(with_content=False)
    files = [f for f in files if f["rel"] not in SPECIAL_FILES]
    catalog_name = f"data/catalog.{version}.js"
    manifest = {}
    for f in files:
        rel = f["rel"]
        dst_rel = catalog_name if rel == "data/catalog.js" else rel
        dst = os.path.join(stage_dir, dst_rel.replace("/", os.sep))
        os.makedirs(os.path.dirname(dst), exist_ok=True)
        if rel == "index.html":
            html = open(f["abs"], encoding="utf-8").read()
            html = html.replace('src="data/catalog.js"', f'src="{catalog_name}"')
            html = html.replace('href="assets/styles.css"', f'href="assets/styles.css?v={version}"')
            html = html.replace('src="assets/search.js"', f'src="assets/search.js?v={version}"')
            html = html.replace('src="assets/app.js"', f'src="assets/app.js?v={version}"')
            with open(dst, "w", encoding="utf-8", newline="\n") as out:
                out.write(html)
        else:
            shutil.copyfile(f["abs"], dst)
        manifest["/" + dst_rel] = f["size"]
    return manifest, version, catalog_name


# ------------------------------------------------------------------ GitHub: запуск облачной сборки
def gh_token():
    for key in ("GH_TOKEN", "GITHUB_TOKEN"):
        v = os.environ.get(key)
        if v and v.strip():
            return v.strip()
    try:
        p = subprocess.run(["gh", "auth", "token"], stdout=subprocess.PIPE, stderr=subprocess.PIPE, timeout=10, creationflags=NO_WINDOW)
        if p.returncode == 0:
            tok = p.stdout.decode("utf-8", "replace").strip()
            if tok:
                return tok
    except Exception:  # noqa
        pass
    return None


def curl_json(method, url, token, body=None, timeout=30):
    cmd = ["curl.exe" if os.name == "nt" else "curl", "-s", "-S", "--max-time", str(timeout), "-X", method, url,
           "-H", "Authorization: Bearer " + token, "-H", "Accept: application/vnd.github+json",
           "-H", "X-GitHub-Api-Version: 2022-11-28"]
    payload = None
    if body is not None:
        payload = json.dumps(body).encode("utf-8")
        cmd += ["-H", "Content-Type: application/json", "--data-binary", "@-"]
    p = subprocess.run(cmd, input=payload if payload is not None else b"", stdout=subprocess.PIPE, stderr=subprocess.PIPE, creationflags=NO_WINDOW)
    return p.stdout.decode("utf-8", "replace").strip()


def _git_blob_sha(raw):
    return hashlib.sha1(b"blob " + str(len(raw)).encode("ascii") + b"\0" + raw).hexdigest()


def push_repo_caches(cfg, token):
    """Обновляет в репозитории через GitHub Contents API небольшие кэши ПК (только изменившиеся):
    tools/coupons_cache.json (купоны Грошыка), tools/kop_cache.json (акции Копеечки) и страницы листовки
    data/leaflets/kopeechka_*.jpg. Нужно потому, что облачные раннеры (зарубежные IP) иногда получают
    от groshyk.by/coupon/ и kopeechka.by пустые заглушки — тогда облако берёт прошлые данные из этих файлов."""
    repo = cfg.get("github_repo") or DEFAULT_REPO
    branch = cfg.get("branch") or "main"
    paths = ["tools/coupons_cache.json", "tools/kop_cache.json"]
    leaflets_dir = os.path.join(ROOT, "data", "leaflets")
    if os.path.isdir(leaflets_dir):
        for fn in sorted(os.listdir(leaflets_dir)):
            if fn.startswith("kopeechka_") and fn.endswith(".jpg"):
                paths.append("data/leaflets/" + fn)
    updated, errors = [], []
    for rel in paths:
        p = os.path.join(ROOT, rel.replace("/", os.sep))
        if not os.path.isfile(p):
            continue
        raw = open(p, "rb").read()
        local_sha = _git_blob_sha(raw)
        url = f"https://api.github.com/repos/{repo}/contents/{rel}"
        existing = curl_json("GET", url + "?ref=" + branch, token)
        sha = None
        try:
            j = json.loads(existing) if existing else {}
            if isinstance(j, dict) and j.get("sha"):
                sha = j["sha"]
                if sha == local_sha:
                    continue  # не изменился
        except Exception:
            pass
        body = {"message": f"chore: update {rel} (PC sync)", "content": base64.b64encode(raw).decode("ascii"), "branch": branch}
        if sha:
            body["sha"] = sha
        out = curl_json("PUT", url, token, body=body)
        if out and '"content"' in out:
            updated.append(rel)
        else:
            errors.append(f"{rel}: {(out or 'пустой ответ')[:140]}")
    return updated, errors


def trigger_cloud_build(cfg, trigger):
    """Запускает workflow_dispatch для workflow из конфига. Возвращает (ok, сообщение)."""
    repo = cfg.get("github_repo") or DEFAULT_REPO
    wf = cfg.get("workflow") or DEFAULT_WORKFLOW
    ref = cfg.get("branch") or "main"
    tok = gh_token()
    if not tok:
        return False, "нет токена GitHub (gh auth login или переменная GH_TOKEN)"
    url = f"https://api.github.com/repos/{repo}/actions/workflows/{wf}/dispatches"
    out = curl_json("POST", url, tok, body={"ref": ref})
    if out:
        return False, f"GitHub API ответил: {out[:240]}"
    return True, f"workflow_dispatch {repo}/{wf}@{ref}"


# ------------------------------------------------------------------ Cloudflare Direct Upload (запасной вариант)
def cf_request(method, url, headers=None, json_body=None, data=None, ctype=None, timeout=180, retries=3):
    hdrs = list(headers or [])
    payload = data
    if json_body is not None:
        payload = json.dumps(json_body, ensure_ascii=False).encode("utf-8")
        hdrs.append("Content-Type: application/json")
    elif ctype:
        hdrs.append("Content-Type: " + ctype)
    cmd_base = ["curl.exe" if os.name == "nt" else "curl", "-s", "-S", "--max-time", str(timeout), "-X", method, url]
    for h in hdrs:
        cmd_base += ["-H", h]
    last = "нет ответа"
    for attempt in range(retries):
        cmd = list(cmd_base)
        if payload is not None:
            cmd += ["--data-binary", "@-"]
        p = subprocess.run(cmd, input=payload, stdout=subprocess.PIPE, stderr=subprocess.PIPE, creationflags=NO_WINDOW)
        txt = p.stdout.decode("utf-8", "replace").strip()
        if not txt:
            last = p.stderr.decode("utf-8", "replace").strip() or "пустой ответ"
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
        return False, None, errs, msg
    return False, None, [], last


def cloudflare_deploy(cfg, trigger):
    """Прямой деплой на Cloudflare Pages (нужны account_id и api_token в конфиге или CF_* в окружении)."""
    API = "https://api.cloudflare.com/client/v4"
    acc, tok = cfg.get("account_id"), cfg.get("api_token")
    if not acc or not tok:
        die("для --cloudflare нужны account_id и api_token Cloudflare (в tools/publish_config.json или CF_ACCOUNT_ID/CF_API_TOKEN)")
    proj = cfg["project_name"]
    auth = ["Authorization: Bearer " + tok]
    log("  [1/5] Проект Pages…")
    ok, res, errs, msg = cf_request("GET", f"{API}/accounts/{acc}/pages/projects/{proj}", auth)
    if not ok:
        codes = [e.get("code") for e in (errs or []) if isinstance(e, dict)]
        if 8000007 in codes:
            log(f"      проекта «{proj}» нет — создаю…")
            ok, res, errs, msg = cf_request("POST", f"{API}/accounts/{acc}/pages/projects", auth,
                                            json_body={"name": proj, "production_branch": cfg["branch"]})
            if not ok:
                raise RuntimeError("не удалось создать проект Pages: " + msg)
        else:
            raise RuntimeError("не удалось прочитать проект Pages: " + msg)
    log(f"      проект: {res.get('name')} · адрес: https://{res.get('subdomain') or proj + '.pages.dev'}")
    log("  [2/5] Токен загрузки…")
    ok, res, errs, msg = cf_request("GET", f"{API}/accounts/{acc}/pages/projects/{proj}/upload-token", auth)
    if not ok or not (res or {}).get("jwt"):
        raise RuntimeError("не удалось получить upload-token: " + msg)
    jwt = res["jwt"]
    files = collect_files(with_content=True)
    total = sum(f["size"] for f in files)
    if len(files) > MAX_FILES:
        die(f"файлов {len(files)} > лимита Cloudflare Pages ({MAX_FILES})")
    for f in files:
        if f["size"] > MAX_FILE_BYTES:
            die(f"файл {f['rel']} больше 25 МБ")
    log("  [3/5] Загрузка файлов на CDN…")
    unique = {}
    for f in files:
        if f["rel"] in SPECIAL_FILES:
            continue
        unique.setdefault(f["hash"], f)
    all_hashes = list(unique.keys())
    jwt_auth = ["Authorization: Bearer " + jwt]
    ok, missing, _, msg = cf_request("POST", f"{API}/pages/assets/check-missing", jwt_auth, json_body={"hashes": all_hashes})
    if not ok:
        missing = all_hashes
    to_upload = [f for f in unique.values() if f["hash"] in set(missing or [])]
    to_upload.sort(key=lambda f: -f["size"])
    skipped = len(unique) - len(to_upload)
    log(f"      файлов: {len(files)} (уникальных {len(unique)}), уже на CDN: {skipped}, к загрузке: {len(to_upload)}")
    buckets, cur, cur_size = [], [], 0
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
        payload = [{"key": f["hash"], "value": base64.b64encode(f["data"]).decode("ascii"),
                    "metadata": {"contentType": f["ctype"]}, "base64": True} for f in bucket]
        log(f"      загрузка {bi}/{len(buckets)}: {len(bucket)} файл(ов), {sum(f['size'] for f in bucket) / 1048576:.1f} МБ…")
        ok, res, errs, msg = cf_request("POST", f"{API}/pages/assets/upload", jwt_auth, json_body=payload, timeout=300)
        if not ok:
            raise RuntimeError("не удалось загрузить файлы: " + msg)
        bad = (res or {}).get("unsuccessful_keys") or []
        if bad:
            raise RuntimeError(f"Cloudflare не принял {len(bad)} файл(ов): {bad[:3]}")
        uploaded += len(bucket)
    cf_request("POST", f"{API}/pages/assets/upsert-hashes", jwt_auth, json_body={"hashes": all_hashes})
    log("  [4/5] Создание деплоя…")
    manifest = {"/" + f["rel"]: f["hash"] for f in files if f["rel"] not in SPECIAL_FILES}
    fields = [("manifest", json.dumps(manifest, ensure_ascii=True, separators=(",", ":"))), ("branch", cfg["branch"]),
              ("commit_message", f"groshyk publish: {trigger} {dt.datetime.now().strftime('%Y-%m-%d %H:%M')}")]
    file_fields = [(sp, sp, open(os.path.join(ROOT, sp), "rb").read(), "text/plain; charset=utf-8")
                   for sp in SPECIAL_FILES if os.path.isfile(os.path.join(ROOT, sp))]
    boundary = "----GroshykBoundary" + uuid.uuid4().hex
    chunks = []
    for name, value in fields:
        chunks.append(f"--{boundary}\r\nContent-Disposition: form-data; name=\"{name}\"\r\n\r\n{value}\r\n".encode("utf-8"))
    for name, filename, content, ctype in file_fields:
        chunks.append((f"--{boundary}\r\nContent-Disposition: form-data; name=\"{name}\"; filename=\"{filename}\"\r\nContent-Type: {ctype}\r\n\r\n").encode("utf-8") + content + b"\r\n")
    chunks.append(f"--{boundary}--\r\n".encode("utf-8"))
    ok, dep, errs, msg = cf_request("POST", f"{API}/accounts/{acc}/pages/projects/{proj}/deployments", auth,
                                    data=b"".join(chunks), ctype="multipart/form-data; boundary=" + boundary, retries=2)
    if not ok:
        raise RuntimeError("не удалось создать деплой: " + msg)
    dep_id = dep.get("id")
    log(f"      деплой {dep_id}: {dep.get('url')}")
    log("  [5/5] Ожидание сборки…")
    final = None
    for attempt in range(20):
        time.sleep(min(1 + attempt, 4))
        ok, res, _, _ = cf_request("GET", f"{API}/accounts/{acc}/pages/projects/{proj}/deployments/{dep_id}", auth)
        if ok and (res.get("latest_stage") or {}).get("name") == "deploy" and (res.get("latest_stage") or {}).get("status") in ("success", "failure"):
            final = res
            break
    if not final or (final.get("latest_stage") or {}).get("status") != "success":
        raise RuntimeError("деплой Cloudflare не завершился успехом")
    payload = {"ok": True, "at": dt.datetime.now().astimezone().isoformat(timespec="seconds"),
               "url": final.get("url") or dep.get("url"), "siteUrl": cfg["site_url"],
               "files": len(files), "uploaded": uploaded, "skipped": skipped, "trigger": trigger}
    write_last_publish(payload)
    log("")
    log("ОПУБЛИКОВАНО на Cloudflare Pages:")
    log(f"  сайт:    {cfg['site_url']}  (если pages.dev недоступен у провайдера — используй GitHub Pages)")
    log(f"  деплой:  {payload['url']}")
    log(f"  файлы:   {len(files)} (загружено {uploaded}, уже было на CDN {skipped})")
    return 0


# ------------------------------------------------------------------ main
def main():
    args = sys.argv[1:]
    dry_run = "--dry-run" in args
    status_only = "--status-only" in args
    use_cf = "--cloudflare" in args
    stage_dir = None
    if "--stage" in args:
        i = args.index("--stage")
        if i + 1 >= len(args):
            die("--stage требует путь к папке, например: publish.py --stage _site")
        stage_dir = args[i + 1]
    trigger = "CLOUD" if os.environ.get("GITHUB_ACTIONS") else "MANUAL"
    if "--trigger" in args:
        i = args.index("--trigger")
        if i + 1 < len(args):
            trigger = args[i + 1].strip().upper() or trigger

    cfg = load_config()

    if status_only or stage_dir or use_cf:
        log("=" * 62)
        log("ГРОШЫК · публикация" + ("  [Cloudflare]" if use_cf else "") + (f"  [stage: {stage_dir}]" if stage_dir else ""))
        log("=" * 62)
    else:
        log("=" * 62)
        log("ГРОШЫК · запуск облачной публикации (GitHub Actions)")
        log("=" * 62)

    status = write_status_file(trigger, cfg)

    if status_only:
        log(f"      status.json: версия {status['version']}, товаров {status['counts']['products']}, "
            f"купонов {status['counts']['coupons']}, акций Копеечки {status['counts']['kopPromos']}, "
            f"Соседей {status['counts']['sosediCatalog']} тов.")
        return 0

    if stage_dir:
        manifest, version, catalog_name = prepare_stage(stage_dir, status)
        total = sum(manifest.values())
        log(f"      _site: {len(manifest)} файлов, {total / 1048576:.2f} МБ; каталог → {catalog_name}")
        log(f"      версия {version}; адрес сайта: {cfg['site_url']}")
        return 0

    if use_cf:
        try:
            return cloudflare_deploy(cfg, trigger)
        except Exception as e:  # noqa
            write_last_publish({"ok": False, "at": dt.datetime.now().astimezone().isoformat(timespec="seconds"), "error": str(e)})
            log("ОШИБКА: " + str(e))
            return 1

    if dry_run:
        files = collect_files(with_content=False)
        total = sum(f["size"] for f in files)
        log(f"      к публикации: {len(files)} файлов, {total / 1048576:.2f} МБ")
        for f in sorted(files, key=lambda x: -x["size"])[:12]:
            log(f"        {f['size'] / 1024:9.1f} КБ  {f['rel']}")
        log(f"      сайт: {cfg['site_url']} · репозиторий: {cfg['github_repo']} · workflow: {cfg['workflow']}")
        log("dry-run: ничего не отправлено.")
        return 0

    # с ПК: status.json уже записан; обновляем кэши купонов/Копеечки/листовки в репо (если изменились) и запускаем облако
    tok = gh_token()
    if tok:
        try:
            updated, errors = push_repo_caches(cfg, tok)
            if updated:
                log("      кэши в репозитории обновлены: " + ", ".join(updated))
            else:
                log("      кэши в репозитории: без изменений")
            for er in errors:
                log("      предупреждение: " + er)
        except Exception as e:  # noqa
            log(f"      кэши в репозитории не обновлены ({e})")
    ok, msg = trigger_cloud_build(cfg, trigger)
    if ok:
        log(f"      облачная сборка запущена: {msg}")
        log(f"      через ~4 минуты обновление появится на {cfg['site_url']}")
        write_last_publish({"ok": True, "at": dt.datetime.now().astimezone().isoformat(timespec="seconds"),
                            "trigger": trigger, "mode": "github-workflow", "siteUrl": cfg["site_url"], "detail": msg})
        return 0
    log(f"      облачная сборка НЕ запущена: {msg}")
    log("      локальные данные и data/status.json обновлены; сайт обновится по расписанию GitHub Actions (каждые 4 часа).")
    write_last_publish({"ok": False, "at": dt.datetime.now().astimezone().isoformat(timespec="seconds"),
                        "trigger": trigger, "mode": "github-workflow", "error": msg})
    return 0


if __name__ == "__main__":
    try:
        sys.exit(main() or 0)
    except SystemExit:
        raise
    except Exception as e:  # noqa
        write_last_publish({"ok": False, "at": dt.datetime.now().astimezone().isoformat(timespec="seconds"), "error": str(e)})
        log("ОШИБКА: " + str(e))
        sys.exit(1)
