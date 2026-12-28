# -*- coding: utf-8 -*-
"""
Локальный мини-сервер «Грошык» (стандартная библиотека Python, без зависимостей).
Нужен для: просмотра сайта на этом ПК и в домашней сети, кнопки «Обновить сейчас»
(синк локально + запуск облачной публикации на GitHub Pages), статуса в реальном времени.

Постоянный доступ из интернета обеспечивает не он, а GitHub Pages (см. publish.py);
локальный сервер полезен, пока ПК включён: мгновенное обновление данных и LAN-адрес.

Запуск:  python tools/server.py [--port 8080] [--host 0.0.0.0]
         или двойной клик по start_server.bat
"""
import argparse
import gzip
import hashlib
import json
import mimetypes
import os
import re
import socket
import subprocess
import sys
import threading
import time
import urllib.parse
from email.utils import formatdate
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

try:
    sys.stdout.reconfigure(encoding="utf-8", errors="replace")
    sys.stderr.reconfigure(encoding="utf-8", errors="replace")
except Exception:  # noqa
    pass

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
TOOLS = os.path.join(ROOT, "tools")
LOG_FILE = os.path.join(TOOLS, "server.log")
LAST_SYNC_FILE = os.path.join(TOOLS, "last_sync.json")
LAST_PUBLISH_FILE = os.path.join(TOOLS, "last_publish.json")
CONFIG_FILE = os.path.join(TOOLS, "publish_config.json")
STATUS_FILE = os.path.join(ROOT, "data", "status.json")
CREATE_NO_WINDOW = 0x08000000 if os.name == "nt" else 0

EXTRA_TYPES = {
    ".html": "text/html; charset=utf-8",
    ".css": "text/css; charset=utf-8",
    ".js": "application/javascript; charset=utf-8",
    ".json": "application/json; charset=utf-8",
    ".svg": "image/svg+xml",
    ".png": "image/png",
    ".jpg": "image/jpeg",
    ".jpeg": "image/jpeg",
    ".ico": "image/x-icon",
    ".webmanifest": "application/manifest+json; charset=utf-8",
}
COMPRESSIBLE = ("text/", "application/javascript", "application/json", "image/svg+xml", "application/manifest+json")

job_lock = threading.Lock()
job_state = {
    "busy": False,
    "mode": None,
    "startedAt": None,
    "finishedAt": None,
    "ok": None,
    "lines": [],
}


def now_iso():
    import datetime as dt
    return dt.datetime.now().astimezone().isoformat(timespec="seconds")


def read_json(path):
    try:
        with open(path, encoding="utf-8") as f:
            return json.load(f)
    except Exception:  # noqa
        return None


def publish_configured():
    if os.environ.get("CF_API_TOKEN") and os.environ.get("CF_ACCOUNT_ID"):
        return True
    cfg = read_json(CONFIG_FILE) or {}
    return bool(cfg.get("github_repo") or (cfg.get("api_token") and cfg.get("account_id")))


def site_url():
    cfg = read_json(CONFIG_FILE) or {}
    return cfg.get("site_url") or "https://vittpikun-cloud.github.io/"


def append_job_line(line):
    line = line.rstrip("\r\n")
    with job_lock:
        job_state["lines"].append(line)
        if len(job_state["lines"]) > 300:
            del job_state["lines"][: len(job_state["lines"]) - 300]
    try:
        with open(LOG_FILE, "a", encoding="utf-8", newline="\n") as f:
            f.write(line + "\n")
    except OSError:
        pass


def run_child(script, extra_args):
    env = dict(os.environ)
    env["PYTHONUTF8"] = "1"
    env["PYTHONIOENCODING"] = "utf-8"
    cmd = [sys.executable, "-u", os.path.join(TOOLS, script)] + list(extra_args)
    p = subprocess.Popen(
        cmd, cwd=ROOT, env=env, stdout=subprocess.PIPE, stderr=subprocess.STDOUT,
        text=True, encoding="utf-8", errors="replace", creationflags=CREATE_NO_WINDOW,
    )
    for line in p.stdout:
        append_job_line(line)
    rc = p.wait()
    return rc


def job_worker(mode):
    ok = False
    try:
        append_job_line(f"[{now_iso()}] старт: синк ({'только акции' if mode == 'partners' else 'полный'})")
        sync_args = ["--partners"] if mode == "partners" else []
        rc = run_child("sync.py", sync_args)
        if rc != 0:
            append_job_line(f"[{now_iso()}] синк завершился с ошибкой (код {rc})")
        elif not publish_configured():
            append_job_line(f"[{now_iso()}] синк готов; публикация пропущена — не настроен tools/publish_config.json")
            ok = True
        else:
            append_job_line(f"[{now_iso()}] статус и запуск облачной сборки (GitHub Actions)")
            rc = run_child("publish.py", ["--trigger", "MANUAL"])
            if rc == 0:
                ok = True
                append_job_line(f"[{now_iso()}] готово: облачная сборка запущена, обновление появится на сайте через ~4 минуты")
            else:
                append_job_line(f"[{now_iso()}] запуск публикации завершился с ошибкой (код {rc})")
    except Exception as e:  # noqa
        append_job_line(f"[{now_iso()}] исключение: {e}")
    finally:
        with job_lock:
            job_state["busy"] = False
            job_state["finishedAt"] = now_iso()
            job_state["ok"] = ok


def start_job(mode):
    with job_lock:
        if job_state["busy"]:
            return False
        job_state.update({
            "busy": True,
            "mode": mode,
            "startedAt": now_iso(),
            "finishedAt": None,
            "ok": None,
            "lines": [],
        })
    threading.Thread(target=job_worker, args=(mode,), daemon=True).start()
    return True


def lan_ips():
    ips = []
    try:
        for info in socket.getaddrinfo(socket.gethostname(), None, socket.AF_INET):
            ip = info[4][0]
            if ip not in ips and not ip.startswith("127."):
                ips.append(ip)
    except OSError:
        pass
    if not ips:
        try:
            s = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
            s.connect(("8.8.8.8", 80))
            ips.append(s.getsockname()[0])
            s.close()
        except OSError:
            pass
    return ips


class Handler(BaseHTTPRequestHandler):
    server_version = "GroshykLocal/1.0"
    protocol_version = "HTTP/1.1"

    def log_message(self, fmt, *args):  # тихий лог: только в файл не пишем, консоль не засоряем
        pass

    # ---------- utils
    def send_json(self, code, obj):
        body = json.dumps(obj, ensure_ascii=False).encode("utf-8")
        self.send_response(code)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Cache-Control", "no-store")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        if self.command != "HEAD":
            self.wfile.write(body)

    def is_loopback(self):
        return self.client_address[0] in ("127.0.0.1", "::1", "::ffff:127.0.0.1")

    # ---------- GET
    def do_GET(self):
        path = urllib.parse.urlsplit(self.path).path
        if path == "/api/status":
            return self.api_status()
        return self.serve_static(path, head=False)

    def do_HEAD(self):
        path = urllib.parse.urlsplit(self.path).path
        return self.serve_static(path, head=True)

    # ---------- POST
    def do_POST(self):
        path = urllib.parse.urlsplit(self.path).path
        length = int(self.headers.get("Content-Length") or 0)
        raw = self.rfile.read(length) if length else b""
        if path == "/api/refresh":
            if not self.is_loopback():
                return self.send_json(403, {"ok": False, "error": "Обновление доступно только с этого ПК (localhost)"})
            mode = "full"
            try:
                body = json.loads(raw.decode("utf-8")) if raw else {}
                if body.get("mode") == "partners":
                    mode = "partners"
            except Exception:  # noqa
                pass
            if start_job(mode):
                return self.send_json(200, {"ok": True, "started": True, "mode": mode})
            return self.send_json(409, {"ok": False, "error": "Обновление уже идёт"})
        return self.send_json(404, {"ok": False, "error": "неизвестный запрос"})

    # ---------- API
    def api_status(self):
        with job_lock:
            job = {k: (list(v) if isinstance(v, list) else v) for k, v in job_state.items()}
        job["lines"] = job["lines"][-10:]
        self.send_json(200, {
            "ok": True,
            "local": True,
            "now": now_iso(),
            "busy": job["busy"],
            "job": job,
            "publishConfigured": publish_configured(),
            "siteUrl": site_url(),
            "status": read_json(STATUS_FILE),
            "lastSync": read_json(LAST_SYNC_FILE),
            "lastPublish": read_json(LAST_PUBLISH_FILE),
        })

    # ---------- static files
    def serve_static(self, url_path, head=False):
        rel = urllib.parse.unquote(url_path or "/")
        if rel.endswith("/"):
            rel += "index.html"
        rel = rel.lstrip("/")
        target = os.path.normpath(os.path.join(ROOT, rel.replace("/", os.sep)))
        if not (target == ROOT or target.startswith(ROOT + os.sep)):
            return self.simple(403, "Forbidden")
        if os.path.isdir(target):
            target = os.path.join(target, "index.html")
        if not os.path.isfile(target):
            return self.simple(404, "Не найдено")
        # не отдаём служебные файлы
        rel_norm = os.path.relpath(target, ROOT).replace("\\", "/")
        if rel_norm.startswith("tools/") or rel_norm.startswith(".") or rel_norm.endswith(".bat") or rel_norm == "README.md":
            return self.simple(404, "Не найдено")

        try:
            st = os.stat(target)
            with open(target, "rb") as f:
                data = f.read()
        except OSError:
            return self.simple(500, "Ошибка чтения файла")

        ext = os.path.splitext(target)[1].lower()
        ctype = EXTRA_TYPES.get(ext) or mimetypes.guess_type(target)[0] or "application/octet-stream"
        etag = '"' + hashlib.md5(data).hexdigest() + '"'
        inm = self.headers.get("If-None-Match")
        if inm and inm.strip() == etag:
            self.send_response(304)
            self.send_header("ETag", etag)
            self.send_header("Cache-Control", "no-cache")
            self.send_header("Content-Length", "0")
            self.end_headers()
            return

        body = data
        use_gzip = (
            not head and len(data) > 1024 and any(ctype.startswith(c) for c in COMPRESSIBLE)
            and "gzip" in (self.headers.get("Accept-Encoding") or "").lower()
        )
        if use_gzip:
            body = gzip.compress(data, compresslevel=6)
        no_cache = rel_norm.endswith((".html", ".json")) or rel_norm.startswith("data/") or rel_norm in ("assets/app.js", "assets/search.js", "assets/styles.css", "manifest.json")
        self.send_response(200)
        self.send_header("Content-Type", ctype)
        self.send_header("Content-Length", str(len(body)))
        self.send_header("ETag", etag)
        self.send_header("Last-Modified", formatdate(st.st_mtime, usegmt=True))
        self.send_header("Cache-Control", "no-cache" if no_cache else "public, max-age=600")
        if use_gzip:
            self.send_header("Content-Encoding", "gzip")
        self.send_header("Vary", "Accept-Encoding")
        self.send_header("X-Content-Type-Options", "nosniff")
        self.end_headers()
        if not head:
            try:
                self.wfile.write(body)
            except (BrokenPipeError, ConnectionResetError):
                pass

    def simple(self, code, text):
        body = text.encode("utf-8")
        self.send_response(code)
        self.send_header("Content-Type", "text/plain; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        if self.command != "HEAD":
            self.wfile.write(body)


def main():
    ap = argparse.ArgumentParser(description="Локальный сервер «Грошык»")
    ap.add_argument("--host", default="0.0.0.0")
    ap.add_argument("--port", type=int, default=8080)
    args = ap.parse_args()

    try:
        httpd = ThreadingHTTPServer((args.host, args.port), Handler)
    except OSError as e:
        print(f"Не удалось занять порт {args.port}: {e}. Возможно, сервер уже запущен.", flush=True)
        sys.exit(1)
    httpd.daemon_threads = True

    print("=" * 62, flush=True)
    print("ГРОШЫК · локальный сервер", flush=True)
    print("=" * 62, flush=True)
    print(f"  на этом ПК:     http://localhost:{args.port}/", flush=True)
    for ip in lan_ips():
        print(f"  в домашней сети: http://{ip}:{args.port}/", flush=True)
    print(f"  всегда онлайн:   {site_url()}  (GitHub Pages, ПК для просмотра не нужен)", flush=True)
    if not publish_configured():
        print("  (!) tools/publish_config.json не настроен — кнопка «Обновить» только обновит локальные данные.", flush=True)
    print("  кнопка «Обновить сейчас» в шапке сайта доступна только с этого ПК (localhost).", flush=True)
    print("  Ctrl+C — остановить сервер.", flush=True)
    try:
        httpd.serve_forever()
    except KeyboardInterrupt:
        print("\nсервер остановлен", flush=True)
    finally:
        httpd.server_close()


if __name__ == "__main__":
    main()
