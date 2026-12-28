# -*- coding: utf-8 -*-
"""
Автообновление сайта на этом ПК: синк данных + запуск облачной публикации на GitHub Pages
(workflow_dispatch через GitHub API, облако само синкает и выкладывает сайт).
Запускается Планировщиком Windows (при входе и каждые 4 часа, см. install_task.bat).

    python tools/auto_publish.py                 # полный синк + запуск облачной сборки
    python tools/auto_publish.py --partners      # только акции Копеечки и Соседей + публикация
    python tools/auto_publish.py --no-publish    # только синк, без публикации
    python tools/auto_publish.py --trigger MANUAL

Логи: tools/auto_publish.log (ротация при > 1 МБ), итог последнего запуска — tools/last_sync.json.
Если интернета нет — тихо выходит (код 0): сайт на GitHub Pages продолжает работать с прошлыми данными.
"""
import datetime as dt
import json
import os
import socket
import subprocess
import sys
import time

try:
    sys.stdout.reconfigure(encoding="utf-8", errors="replace")
    sys.stderr.reconfigure(encoding="utf-8", errors="replace")
except Exception:  # noqa
    pass

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
TOOLS = os.path.join(ROOT, "tools")
LOG_FILE = os.path.join(TOOLS, "auto_publish.log")
LAST_SYNC_FILE = os.path.join(TOOLS, "last_sync.json")
LAST_PUBLISH_FILE = os.path.join(TOOLS, "last_publish.json")
LOG_MAX_BYTES = 1024 * 1024
CREATE_NO_WINDOW = 0x08000000 if os.name == "nt" else 0


def stamp():
    return dt.datetime.now().astimezone().strftime("%Y-%m-%d %H:%M:%S")


def rotate_log():
    try:
        if os.path.isfile(LOG_FILE) and os.path.getsize(LOG_FILE) > LOG_MAX_BYTES:
            old = LOG_FILE + ".old"
            if os.path.isfile(old):
                os.remove(old)
            os.replace(LOG_FILE, old)
    except OSError:
        pass


def write_log(lines, echo=True):
    try:
        os.makedirs(TOOLS, exist_ok=True)
        with open(LOG_FILE, "a", encoding="utf-8", newline="\n") as f:
            for ln in lines:
                f.write(ln + "\n")
    except OSError:
        pass
    if echo:
        for ln in lines:
            print(ln, flush=True)


def write_json(path, obj):
    try:
        tmp = path + ".tmp"
        with open(tmp, "w", encoding="utf-8", newline="\n") as f:
            json.dump(obj, f, ensure_ascii=False, indent=1)
        os.replace(tmp, path)
    except OSError:
        pass


def internet_ok():
    for host, port in (("api.cloudflare.com", 443), ("1.1.1.1", 443)):
        try:
            socket.create_connection((host, port), timeout=6).close()
            return True
        except OSError:
            continue
    return False


def run_step(script, extra_args, timeout):
    """Запускает python-скрипт из tools/, возвращает (код, текст вывода, секунды)."""
    env = dict(os.environ)
    env["PYTHONUTF8"] = "1"
    env["PYTHONIOENCODING"] = "utf-8"
    cmd = [sys.executable, "-u", os.path.join(TOOLS, script)] + list(extra_args)
    t0 = time.time()
    try:
        p = subprocess.run(
            cmd, cwd=ROOT, env=env, stdout=subprocess.PIPE, stderr=subprocess.STDOUT,
            timeout=timeout, creationflags=CREATE_NO_WINDOW,
        )
        out = p.stdout.decode("utf-8", "replace")
        return p.returncode, out, time.time() - t0
    except subprocess.TimeoutExpired as e:
        out = (e.stdout or b"").decode("utf-8", "replace")
        return 124, out + f"\n[таймаут {timeout} c]", time.time() - t0
    except Exception as e:  # noqa
        return 125, f"[не удалось запустить {script}: {e}]", time.time() - t0


def main():
    args = sys.argv[1:]
    partners_only = "--partners" in args
    no_publish = "--no-publish" in args
    trigger = "CLOUD" if os.environ.get("GITHUB_ACTIONS") else "AUTO"
    if "--trigger" in args:
        i = args.index("--trigger")
        if i + 1 < len(args):
            trigger = args[i + 1].strip().upper() or trigger
    mode = "partners" if partners_only else "full"

    rotate_log()
    t_start = time.time()
    write_log([f"[{stamp()}] === Автообновление ({mode}, триггер {trigger}) ==="])

    if not internet_ok():
        write_log([f"[{stamp()}] нет интернета — пропуск (сайт на Cloudflare работает с прошлыми данными)"])
        return 0

    # 1. синк
    sync_args = ["--partners"] if partners_only else []
    code, out, secs = run_step("sync.py", sync_args, timeout=900)
    tail = [ln for ln in out.splitlines() if ln.strip()][-25:]
    write_log([f"[{stamp()}] sync.py: код {code}, {secs:.0f} c"] + tail)
    sync_result = {
        "at": dt.datetime.now().astimezone().isoformat(timespec="seconds"),
        "ok": code == 0,
        "mode": mode,
        "trigger": trigger,
        "seconds": round(secs, 1),
    }
    if code != 0:
        sync_result["error"] = "sync.py завершился с ошибкой (код %s)" % code
        write_json(LAST_SYNC_FILE, sync_result)
        write_log([f"[{stamp()}] СИНК НЕ УДАЛСЯ — публикация пропущена"])
        return 1
    write_json(LAST_SYNC_FILE, sync_result)

    # 2. публикация
    if no_publish:
        write_log([f"[{stamp()}] публикация отключена (--no-publish)"])
        return 0
    code, out, secs = run_step("publish.py", ["--trigger", trigger], timeout=600)
    tail = [ln for ln in out.splitlines() if ln.strip()][-18:]
    write_log([f"[{stamp()}] publish.py: код {code}, {secs:.0f} c"] + tail)
    if code != 0:
        write_log([f"[{stamp()}] ЗАПУСК ПУБЛИКАЦИИ НЕ УДАЛСЯ (данные локально обновлены; сайт обновится по расписанию GitHub Actions)"])
        return 1
    try:
        pub = json.load(open(LAST_PUBLISH_FILE, encoding="utf-8"))
        if pub.get("mode") == "github-workflow" and pub.get("ok"):
            write_log([f"[{stamp()}] ГОТОВО: облачная сборка запущена ({pub.get('detail')}); {time.time() - t_start:.0f} c"])
        elif pub.get("ok"):
            write_log([f"[{stamp()}] ГОТОВО: {pub.get('siteUrl')} · {time.time() - t_start:.0f} c"])
        else:
            write_log([f"[{stamp()}] ЛОКАЛЬНЫЙ СИНК ГОТОВ, облачная сборка не запущена: {pub.get('error')} · {time.time() - t_start:.0f} c"])
    except Exception:  # noqa
        write_log([f"[{stamp()}] ГОТОВО за {time.time() - t_start:.0f} c"])
    return 0


if __name__ == "__main__":
    try:
        sys.exit(main())
    except SystemExit:
        raise
    except Exception as e:  # noqa
        write_log([f"[{stamp()}] КРИТИЧЕСКАЯ ОШИБКА: {e}"])
        sys.exit(1)
