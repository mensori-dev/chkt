# -*- coding: utf-8 -*-
"""Автосборка расписания в Yandex Cloud Functions.

Расписание ЧКТ отдаёт PDF только российским адресам, поэтому GitHub и Cloudflare
не подходят. Эта функция крутится в Яндекс Облаке по таймеру: скачивает PDF,
разбирает их тем же парсером, что и локальная сборка, и отправляет готовый JSON
воркеру бота. Воркер сравнивает с текущим schedule.json и коммитит в GitHub,
если данные реально изменились.

Переменные окружения:
  SCHEDULE_KEY  — общий ключ с воркером (обязательно)
  CHKT_URL      — адрес воркера, по умолчанию боевой
"""
import json
import os
import sys
import time
import traceback
import urllib.error
import urllib.parse
import urllib.request

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
# при локальном запуске build.py лежит на уровень выше, в облаке — рядом
if os.path.isfile(os.path.join(os.path.dirname(HERE), "build.py")):
    sys.path.insert(0, os.path.dirname(HERE))
import build  # noqa: E402

WORKER = os.environ.get("CHKT_URL", "https://chkt-bot.clownhaise.workers.dev").rstrip("/")
DATA = "/tmp/chkt"


def post(payload):
    key = os.environ["SCHEDULE_KEY"]
    body = json.dumps(payload, ensure_ascii=False).encode("utf-8")
    last = None
    for attempt in range(3):
        try:
            req = urllib.request.Request(
                WORKER + "/schedule?key=" + urllib.parse.quote(key),
                data=body,
                method="POST",
                headers={"content-type": "application/json", "user-agent": "chkt-yandex/1.0"},
            )
            with urllib.request.urlopen(req, timeout=120) as r:
                return r.status, r.read().decode("utf-8")
        except Exception as e:
            last = e
            time.sleep(3)
    raise last


def handler(event, context):
    try:
        days = build.collect(True, DATA)
        if len(days) < 2:
            msg = "годных дней меньше двух, ничего не отправляю"
            print(msg)
            return {"ok": False, "error": msg}

        payload = build.build_payload(days)
        status, answer = post(payload)
        print("worker:", status, answer)
        return {"ok": status == 200, "days": len(days), "worker": answer}
    except urllib.error.HTTPError as e:
        detail = e.read().decode("utf-8", "replace")[:300]
        print("http error:", e.code, detail)
        return {"ok": False, "error": "http %d: %s" % (e.code, detail)}
    except Exception as e:
        print(traceback.format_exc())
        return {"ok": False, "error": str(e)}
