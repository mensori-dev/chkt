# -*- coding: utf-8 -*-
"""Автосборка расписания в Yandex Cloud Functions.

Расписание ЧКТ отдаёт PDF только российским адресам, поэтому GitHub и Cloudflare
не подходят. Эта функция крутится в Яндекс Облаке по таймеру: скачивает PDF,
разбирает их тем же парсером, что и локальная сборка, и коммитит schedule.json
в GitHub, если данные реально изменились. Воркер бота сам замечает изменения
на сайте и рассылает уведомления.

Переменные окружения:
  GITHUB_TOKEN  — токен с правом записи в репозиторий (обязательно)
  GH_REPO       — репозиторий, по умолчанию mensori-dev/chkt
"""
import base64
import json
import os
import sys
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
    with urllib.request.urlopen(req, timeout=60) as r:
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


def download(url, path):
    req = urllib.request.Request(url, headers={"user-agent": "chkt-yandex/1.0"})
    with urllib.request.urlopen(req, timeout=60) as r:
        data = r.read()
    with open(path, "wb") as f:
        f.write(data)


def handler(event, context):
    try:
        days = build.collect(True, DATA)
        if len(days) < 2:
            msg = "годных дней меньше двух, ничего не публикую"
            print(msg)
            return {"ok": False, "error": msg}

        payload = build.build_payload(days)
        result = commit(payload)
        print("github:", json.dumps(result))

        exam_result = None
        try:
            os.makedirs(DATA, exist_ok=True)
            pdf_path = os.path.join(DATA, "ekzameny.pdf")
            download(EXAMS_URL, pdf_path)
            doc = exams_mod.build(pdf_path)
            count, groups = exams_mod.check(doc)
            exam_result = {
                "entries": count,
                "groups": groups,
                "github": commit_file(EXAMS_FILE, doc, "entries", "Экзамены обновлены автоматически"),
            }
            print("exams:", json.dumps(exam_result, ensure_ascii=False))
        except Exception as e:
            # Экзамены не должны валить сборку расписания.
            print("exams error:", traceback.format_exc())
            exam_result = {"ok": False, "error": str(e)}

        return {"ok": True, "days": len(days), "github": result, "exams": exam_result}
    except urllib.error.HTTPError as e:
        detail = e.read().decode("utf-8", "replace")[:300]
        print("http error:", e.code, detail)
        return {"ok": False, "error": "http %d: %s" % (e.code, detail)}
    except Exception as e:
        print(traceback.format_exc())
        return {"ok": False, "error": str(e)}
