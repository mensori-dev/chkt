#!/usr/bin/env python
# -*- coding: utf-8 -*-
"""Сборка расписания ЧКТ: скачать PDF с сайта, разобрать, проверить, записать schedule.json.

Запуск:
  py tools/build.py            # скачать и собрать
  py tools/build.py --local    # не скачивать, брать PDF из data/
  py tools/build.py --check    # ничего не писать, только проверить и показать итог
"""
import os
import sys
import json
import time
import urllib.error
import urllib.request
from datetime import date, datetime, timezone, timedelta
from email.utils import parsedate_to_datetime

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(HERE)
sys.path.insert(0, HERE)
from parser import parse_file, FILES, BELLS, WEEKDAYS  # noqa: E402

BASE = "https://21chkt.ru/sites/default/files/files/Zamena/"
DATA = os.path.join(ROOT, "data")
OUT = os.path.join(ROOT, "schedule.json")
MIN_GROUPS = 15
MIN_LESSONS = 80
FRIDAY_MIN_LESSONS = 70
FRIDAY_MIN_GROUPS = 43


def fetch(stem, path, timeout=15, attempts=2):
    """Скачать PDF. Таймаут короткий: если сайт недоступен, лучше честно
    сказать об этом за полминуты, чем висеть до лимита функции."""
    url = BASE + stem + ".pdf"
    last = None
    for attempt in range(attempts):
        try:
            req = urllib.request.Request(url, headers={"User-Agent": "chkt-schedule/1.0"})
            with urllib.request.urlopen(req, timeout=timeout) as r:
                body = r.read()
                modified = r.headers.get("Last-Modified")
            with open(path, "wb") as f:
                f.write(body)
            return modified
        except urllib.error.HTTPError:
            raise
        except Exception as e:
            last = e
            time.sleep(1)
    raise last


def failed_files(stats):
    """Неудачные файлы в виде «файл: причина» — для текста ошибки."""
    return [stem + ": " + (info.get("error") or "нет данных")
            for stem, info in stats.items() if not info.get("ok")]


def blocking_files(stats):
    """Неудачные файлы, из-за которых публиковать нельзя.

    Пустой PDF значит, что сайт ещё не выложил этот день. Сеть, http, битый
    PDF и отсутствие даты — настоящие сбои, при них сборка отменяется.
    """
    return [stem for stem, info in stats.items()
            if not info.get("ok") and not info.get("empty")]


def today_msk():
    """Сегодняшняя дата по Москве: по ней отсекаем полностью устаревшую сборку."""
    return datetime.now(timezone(timedelta(hours=3))).date().isoformat()


def count_lessons(day):
    return sum(len(v) for v in day["groups"].values())


def lesson_floor(day, prior_days):
    """Lower the Friday floor only for the full, verified roster of this week."""
    if day.get("file") != "5_pyatnica.pdf":
        return MIN_LESSONS
    try:
        current = date.fromisoformat(day["date"])
    except (ValueError, KeyError, TypeError):
        return MIN_LESSONS
    groups = day["groups"]
    if current.weekday() != 4 or len(groups) < FRIDAY_MIN_GROUPS or not all(groups.values()):
        return MIN_LESSONS
    monday = (current - timedelta(days=4)).isoformat()
    recent = max((d for d in prior_days if monday <= d["date"] < day["date"]),
                 key=lambda d: d["date"], default=None)
    if recent is not None and groups.keys() == recent["groups"].keys():
        return FRIDAY_MIN_LESSONS
    return MIN_LESSONS


def check_day(day, prior_days=()):
    """Возвращает причину отказа или None, если день выглядит нормально."""
    if len(day["groups"]) < MIN_GROUPS:
        return "групп %d, меньше порога %d" % (len(day["groups"]), MIN_GROUPS)
    total = count_lessons(day)
    floor = lesson_floor(day, prior_days)
    if total < floor:
        return "пар %d, меньше порога %d" % (total, floor)
    for group, lessons in day["groups"].items():
        for les in lessons:
            if not les["subject"]:
                return "у пары %s/%s пустой предмет" % (group, les["n"])
            if les["n"] > 0 and not les.get("time"):
                return "у пары %s/%s нет времени" % (group, les["n"])
    return None


def collect(download=True, data_dir=None, stats=None, budget=50):
    """Скачать и разобрать PDF. Возвращает дни, прошедшие проверку.

    stats — необязательный словарь: заполняется по каждому дню сведениями о
    скачивании (ok, ms, error), чтобы вызывающий мог рассказать, что именно
    сломалось на стороне сайта колледжа.

    budget — сколько секунд всего отводится на скачивание. Если сайт недоступен,
    сборка прекращается сразу, а не висит до лимита функции.
    """
    data_dir = data_dir or DATA
    os.makedirs(data_dir, exist_ok=True)
    started_all = time.time()
    days = []
    for stem in FILES:
        path = os.path.join(data_dir, stem + ".pdf")
        info = {"ok": False}
        if stats is not None:
            stats[stem] = info
        lm = None
        if download:
            if time.time() - started_all > budget:
                info["error"] = "не успел: сайт слишком долго не отвечает"
                info["network"] = True
                print("%s: не успел, прекращаю скачивание" % stem)
                break
            started = time.time()
            try:
                lm = fetch(stem, path)
                info["ms"] = int((time.time() - started) * 1000)
            except urllib.error.HTTPError as e:
                info["ms"] = int((time.time() - started) * 1000)
                info["error"] = "http %d" % e.code
                print("%s: http %d" % (stem, e.code))
                if e.code != 404:
                    break
                continue
            except Exception as e:
                info["ms"] = int((time.time() - started) * 1000)
                info["error"] = str(e) or e.__class__.__name__
                info["network"] = True
                print("%s: не скачался (%s), прекращаю" % (stem, e))
                # Сайт не отвечает: остальные файлы всё равно не скачаются.
                break
        if not os.path.isfile(path):
            info["error"] = info.get("error") or "файла нет"
            print("%s: файла нет, пропускаю" % stem)
            continue

        day, err = parse_file(path)
        if err:
            info["error"] = err
            # Пустой PDF — это ещё не выложенный день, а не сбой источника.
            # Остальные ошибки (сеть, http, битый PDF, нет даты) сюда не входят.
            info["empty"] = (err == "в PDF нет текста")
            print("%s: %s, пропускаю" % (stem, err))
            continue
        if lm:
            try:
                day["modified"] = parsedate_to_datetime(lm).isoformat(timespec="seconds")
            except Exception:
                pass
        bad = check_day(day, days)
        if bad:
            info["error"] = bad
            print("%s: %s, НЕ публикую" % (stem, bad))
            continue
        info["ok"] = True
        info["date"] = day["date"]
        info["groups"] = len(day["groups"])
        info["lessons"] = count_lessons(day)
        print("%s: %s, групп %d, пар %d" % (stem, day["date"], len(day["groups"]), count_lessons(day)))
        days.append(day)

    # один и тот же день не должен приехать дважды: оставляем более свежий файл
    by_date = {}
    for day in days:
        old = by_date.get(day["date"])
        if old is None or day["modified"] > old["modified"]:
            by_date[day["date"]] = day
    return [by_date[d] for d in sorted(by_date)]


def build_payload(days):
    return {
        "generatedAt": datetime.now(timezone(timedelta(hours=3))).isoformat(timespec="seconds"),
        "source": "https://21chkt.ru/raspisanie",
        "calls": {"A": BELLS["A"], "B": BELLS["B"]},
        "days": days,
    }


def main(argv):
    local = "--local" in argv
    check_only = "--check" in argv
    stats = {}
    days = collect(not local, stats=stats)

    # То же правило, что в облачной функции: пустые PDF не мешают собрать
    # готовые дни, а сетевой сбой или битый PDF отменяют публикацию целиком.
    blocking = blocking_files(stats)
    if not days:
        print("источник не дал расписание — " + ("; ".join(failed_files(stats)) or "нет дней"))
        return 1
    if blocking:
        print("источник не дал расписание — " + "; ".join(failed_files(stats)))
        return 1
    today = today_msk()
    if all(day["date"] < today for day in days):
        print("источник дал только прошедшие дни, сборка отменена")
        return 1

    # защита от резкого обеднения: в тот же день пар не может стать вдвое меньше
    old = None
    if os.path.isfile(OUT):
        try:
            old = json.load(open(OUT, encoding="utf-8"))
        except Exception:
            old = None
    if old:
        old_by_date = {d["date"]: count_lessons(d) for d in old.get("days", [])}
        for day in days:
            was = old_by_date.get(day["date"])
            now = count_lessons(day)
            if was and now < was * 0.8:
                print("%s: было %d пар, стало %d — публикацию отменяю" % (day["date"], was, now))
                return 1

    result = build_payload(days)
    if check_only:
        print("проверка ок, дней %d, пар %d" % (len(days), sum(count_lessons(d) for d in days)))
        return 0
    if old and old.get("days") == result["days"]:
        print("без изменений")
        return 0
    with open(OUT, "w", encoding="utf-8") as f:
        json.dump(result, f, ensure_ascii=False, indent=1)
    print("записано %s: дней %d, пар %d" % (OUT, len(days), sum(count_lessons(d) for d in days)))
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
