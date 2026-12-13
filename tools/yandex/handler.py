# -*- coding: utf-8 -*-
"""Автосборка расписания в Yandex Cloud Functions.

Расписание ЧКТ отдаёт PDF только российским адресам, поэтому GitHub и Cloudflare
не подходят. Эта функция крутится в Яндекс Облаке по таймеру: скачивает PDF,
разбирает их тем же парсером, что и локальная сборка, и коммитит schedule.json
в GitHub, если данные реально изменились. Воркер бота сам замечает изменения
на сайте и рассылает уведомления.

Функцию можно дёрнуть руками по HTTPS:
  https://functions.yandexcloud.net/<id>?key=<REFRESH_KEY>
и она вернёт, что ответил сайт колледжа и были ли изменения. Тем же вызовом
пользуется админка бота.

Переменные окружения:
  GITHUB_TOKEN  — токен с правом записи в репозиторий (обязательно)
  GH_REPO       — репозиторий, по умолчанию mensori-dev/chkt
  REFRESH_KEY   — ключ для ручного запуска и для отчёта воркеру
  WORKER_URL    — адрес воркера для отчёта о проверке
"""
import base64
import datetime
import json
import os
import sys
import time
import traceback
import urllib.error
import urllib.request

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
# при локальном запуске build.py лежит на уровень выше, в облаке — рядом
if os.path.isfile(os.path.join(os.path.dirname(HERE), "build.py")):
    sys.path.insert(0, os.path.dirname(HERE))
import build  # noqa: E402
import exams as exams_mod  # noqa: E402

API = "https://api.github.com"
REPO = os.environ.get("GH_REPO", "mensori-dev/chkt")
FILE = "schedule.json"
EXAMS_FILE = "exams.json"
EXAMS_URL = "https://21chkt.ru/sites/default/files/files/studentu/raspisanie_ekzamenov_1_polugodie.pdf"
DATA = "/tmp/chkt"
REFRESH_KEY = os.environ.get("REFRESH_KEY", "")
WORKER_URL = (os.environ.get("WORKER_URL") or "").rstrip("/")
TIMING = {"site_ms": 0}


def gh(method, path, body=None):
    data = json.dumps(body, ensure_ascii=False).encode("utf-8") if body is not None else None
    req = urllib.request.Request(
        API + "/repos/" + REPO + path,
        data=data,
        method=method,
        headers={
            "authorization": "Bearer " + os.environ["GITHUB_TOKEN"],
            "accept": "application/vnd.github+json",
            "user-agent": "chkt-yandex/1.0",
            "content-type": "application/json",
            "x-github-api-version": "2022-11-28",
        },
    )
    with urllib.request.urlopen(req, timeout=30) as r:
        text = r.read().decode("utf-8") or "{}"
        return r.status, json.loads(text)


def commit_file(path, payload, key, message):
    try:
        status, info = gh("GET", "/contents/" + path + "?ref=main")
    except urllib.error.HTTPError as e:
        if e.code != 404:
            raise
        info = {}
    sha = info.get("sha")
    raw = base64.b64decode((info.get("content") or "").replace("\n", "")).decode("utf-8")
    try:
        old = json.loads(raw)
    except Exception:
        old = {}
    if old.get(key) == payload[key]:
        return {"changed": False}

    text = json.dumps(payload, ensure_ascii=False, indent=1) + "\n"
    body = {
        "message": message,
        "content": base64.b64encode(text.encode("utf-8")).decode("ascii"),
        "branch": "main",
    }
    if sha:
        body["sha"] = sha
    st, res = gh("PUT", "/contents/" + path, body)
    return {"changed": True, "status": st, "commit": (res.get("commit") or {}).get("sha")}


def commit(payload):
    return commit_file(FILE, payload, "days", "Расписание обновлено автоматически")


def download(url, path, timeout=25):
    req = urllib.request.Request(url, headers={"user-agent": "chkt-yandex/1.0"})
    with urllib.request.urlopen(req, timeout=timeout) as r:
        data = r.read()
    with open(path, "wb") as f:
        f.write(data)


def reply(code, payload, http):
    """Для таймера возвращаем словарь, для HTTPS — ответ с CORS."""
    if not http:
        return payload
    return {
        "statusCode": code,
        "headers": {
            "content-type": "application/json; charset=utf-8",
            "access-control-allow-origin": "*",
            "cache-control": "no-store",
        },
        "body": json.dumps(payload, ensure_ascii=False),
    }


def timed_collect(stats):
    """Скачать PDF и запомнить, сколько на это ушло времени."""
    started = time.time()
    try:
        return build.collect(True, DATA, stats)
    finally:
        TIMING["site_ms"] = int((time.time() - started) * 1000)


def report(result):
    """Рассказать воркеру, как прошла проверка. Не должно ломать сборку.

    Возвращает короткий статус: его видно в ответе функции, поэтому молчащий
    отчёт больше не приходится искать по логам.
    """
    if not WORKER_URL or not REFRESH_KEY:
        return {"ok": False, "error": "не задан WORKER_URL или REFRESH_KEY"}
    exams = result.get("exams") or {}
    body = {
        "key": REFRESH_KEY,
        "ok": bool(result.get("ok")),
        "days": int(result.get("days") or 0),
        "changed": bool((result.get("github") or {}).get("changed")),
        "exams": int(exams.get("entries") or 0),
        "ms": int(result.get("site_ms") or result.get("ms") or 0),
        "note": str(result.get("error") or "")[:300],
    }
    req = urllib.request.Request(
        WORKER_URL + "/source-status",
        data=json.dumps(body).encode("utf-8"),
        method="POST",
        headers={"content-type": "application/json", "user-agent": "chkt-yandex/1.0"},
    )
    last = None
    for attempt in range(2):
        try:
            with urllib.request.urlopen(req, timeout=20) as r:
                text = r.read().decode("utf-8", "replace")
                return {"ok": True, "status": r.status, "answer": text[:200]}
        except urllib.error.HTTPError as e:
            # 403 не лечится повтором: ключ либо свой, либо нет.
            try:
                text = e.read().decode("utf-8", "replace")
            except Exception:
                text = ""
            return {"ok": False, "status": e.code, "error": text[:200] or str(e)}
        except Exception as e:
            last = e
            print("report error:", e)
            if attempt == 0:
                time.sleep(2)
    return {"ok": False, "error": str(last)}


def run():
    stats = {}
    try:
        days = timed_collect(stats)
    except Exception as e:
        traceback.print_exc()
        return {"ok": False, "error": "источник: " + str(e), "files": stats}

    # Пустые PDF — ещё не выложенные дни, они публикации не мешают.
    # Всё остальное (сеть, http, битый PDF, нет даты) — сбой источника:
    # в таком случае ничего не публикуем, даже если часть дней разобралась.
    blocking = build.blocking_files(stats)
    if not days:
        bad = build.failed_files(stats)
        return {
            "ok": False,
            "error": "источник не дал расписание — " + ("; ".join(bad) or "нет дней"),
            "files": stats,
        }
    if blocking:
        bad = build.failed_files(stats)
        return {
            "ok": False,
            "error": "источник не дал расписание — " + "; ".join(bad),
            "days": len(days),
            "files": stats,
        }

    # Если все разобранные дни уже прошли, публиковать нечего: это старые
    # файлы, которые остались на сайте, а новый день ещё не выложили.
    today = build.today_msk()
    if all(day["date"] < today for day in days):
        return {
            "ok": False,
            "error": "источник дал только прошедшие дни (" +
                     ", ".join(day["date"] for day in days) + "), ничего не публикую",
            "days": len(days),
            "files": stats,
        }

    # Если сайт отдал только часть PDF, лучше ничего не публиковать: иначе
    # в расписании пропадут дни, которые просто не успели скачаться.
    net_bad = [stem for stem, info in stats.items() if info.get("network")]
    if net_bad:
        return {
            "ok": False,
            "error": "сайт ответил не полностью (" + ", ".join(net_bad) + "), ничего не публикую",
            "days": len(days),
            "files": stats,
        }

    payload = build.build_payload(days)
    try:
        result = commit(payload)
    except Exception as e:
        traceback.print_exc()
        return {"ok": False, "error": "github: " + str(e), "days": len(days), "files": stats}
    print("github:", json.dumps(result))

    exam_result = None
    try:
        os.makedirs(DATA, exist_ok=True)
        pdf_path = os.path.join(DATA, "ekzameny.pdf")
        started = time.time()
        download(EXAMS_URL, pdf_path)
        doc = exams_mod.build(pdf_path)
        count, groups = exams_mod.check(doc)
        exam_result = {
            "entries": count,
            "groups": groups,
            "ms": int((time.time() - started) * 1000),
            "github": commit_file(EXAMS_FILE, doc, "entries", "Экзамены обновлены автоматически"),
        }
        print("exams:", json.dumps(exam_result, ensure_ascii=False))
    except Exception as e:
        # Экзамены не должны валить сборку расписания.
        print("exams error:", traceback.format_exc())
        exam_result = {"ok": False, "error": str(e)}

    return {"ok": True, "days": len(days), "github": result, "exams": exam_result, "files": stats}


def handler(event, context):
    http = bool(event) and ("httpMethod" in event or "requestContext" in event)
    if http and REFRESH_KEY:
        query = (event.get("queryStringParameters") or {})
        if str(query.get("key") or "") != REFRESH_KEY:
            return reply(403, {"ok": False, "error": "forbidden"}, http)

    started = time.time()
    try:
        result = run()
    except Exception as e:
        print(traceback.format_exc())
        result = {"ok": False, "error": str(e)}
    result["ms"] = int((time.time() - started) * 1000)
    result["site_ms"] = TIMING.get("site_ms", 0)
    result["at"] = datetime.datetime.now(datetime.timezone.utc).isoformat(timespec="seconds")
    result["report"] = report(result)
    return reply(200 if result.get("ok") else 502, result, http)
