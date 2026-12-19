#!/usr/bin/env python
# -*- coding: utf-8 -*-
"""Парсер расписания ЧКТ: PDF с сайта -> JSON.

Запуск:  py tools/parse.py data\1_ponedelnik.pdf ...
Без аргументов берёт только непустые файлы из data/.
"""
import sys, os, re, json, io, collections
from datetime import datetime, date, timedelta
import pdfplumber

FILES = ["1_ponedelnik", "2_vtornik", "3_sreda", "4_chetverg", "5_pyatnica"]

WEEKDAYS = ["понедельник", "вторник", "среда", "четверг", "пятница", "суббота", "воскресенье"]
# в заголовках бывает винительный падеж: «на среду»
WEEKDAY_STEMS = ["понедельник", "вторник", "сред", "четверг", "пятниц", "суббот", "воскрес"]
MONTHS = ["января", "февраля", "марта", "апреля", "мая", "июня",
          "июля", "августа", "сентября", "октября", "ноября", "декабря"]

BELLS = {
    "A": ["08:00-09:30", "09:50-11:20", "11:50-13:20", "13:30-15:00",
          "15:30-17:00", "17:10-18:40", "18:50-20:20"],
    "B": ["08:00-09:30", "09:50-11:20", "11:50-13:20", "14:10-15:40",
          "16:00-17:30", "17:40-19:10", "19:20-20:50"],
}

PAIR_RE = re.compile(r"^(\d)\s*п\.?$")
START_TIME_RE = re.compile(r"^(\d{1,2})[.:](\d{2})$")
TIME_RE = re.compile(r"^(\d{1,2}[.:]\d{2})\s*[-–]\s*(\d{1,2}[.:]\d{2})\s*")
GROUP_PREFIX_RE = re.compile(r"^[А-Яа-яA-Za-z.\-]+-$")
GROUP_DIGITS_RE = re.compile(r"^\d{1,2}$")

FLAGS = [
    ("self", re.compile(r"сам\.?\s*раб\.?", re.I)),
    ("exam", re.compile(r"диф\.?\s*зач|экзамен", re.I)),
    ("remote", re.compile(r"\(дист\.?\)|дист\.", re.I)),
]


def norm(s):
    return re.sub(r"\s+", " ", (s or "")).strip()


def clean_group(s):
    """«Л- 31» из PDF -> «Л-31»; коды групп пробелов не содержат."""
    s = norm(s)
    if re.fullmatch(r"[А-Яа-яA-Za-z.\-]+\s*\d{1,2}", s):
        return re.sub(r"\s+", "", s)
    return s


def borders_from_rects(page):
    """Шесть вертикальных границ таблицы из прямоугольников ячеек."""
    edges = collections.Counter()
    for r in page.rects:
        edges[round(float(r["x0"]), 1)] += 1
        edges[round(float(r["x1"]), 1)] += 1
    total_rows = max(edges.values(), default=0)
    if not total_rows:
        return None
    # граница встречается почти в каждой строке таблицы
    strong = sorted(x for x, c in edges.items() if c >= total_rows * 0.4)
    merged = []
    for x in strong:
        if not merged or x - merged[-1] > 2:
            merged.append(x)
    if len(merged) != 6:
        return None
    return merged


def page_rows(page, borders):
    words = page.extract_words(x_tolerance=1.5, y_tolerance=3,
                               keep_blank_chars=False, use_text_flow=False)
    if not words:
        return []
    def col_of(w):
        cx = (float(w["x0"]) + float(w["x1"])) / 2
        idx = 0
        for i in range(1, len(borders) - 1):
            if cx >= borders[i]:
                idx = i
        if cx >= borders[-1]:
            idx = len(borders) - 2
        if cx < borders[0]:
            idx = 0
        return idx

    # соседние строки таблицы отстоят на ~12.6 пт, поэтому 5 пт хватает
    # чтобы собрать ячейки одной строки и не склеить разные
    words = sorted(words, key=lambda w: (float(w["top"]), float(w["x0"])))
    bands = []
    for w in words:
        top = float(w["top"])
        if bands and top - bands[-1]["top"] <= 5:
            bands[-1]["words"].append(w)
        else:
            bands.append({"top": top, "words": [w]})

    out = []
    for band in bands:
        cells = ["", "", "", "", ""]
        buckets = collections.defaultdict(list)
        for w in band["words"]:
            buckets[col_of(w)].append(w)
        for idx, ws in buckets.items():
            ws.sort(key=lambda w: float(w["x0"]))
            cells[idx] = norm(" ".join(w["text"] for w in ws))
        if any(cells):
            out.append({"top": band["top"], "cells": cells})
    return out


def parse_pdf(path):
    with pdfplumber.open(path) as pdf:
        all_rows = []
        title = ""
        for pno, page in enumerate(pdf.pages):
            raw = page.extract_text() or ""
            if pno == 0:
                first = [l for l in raw.splitlines() if l.strip()]
                title = norm(first[0]) if first else ""
            borders = borders_from_rects(page)
            if not borders:
                continue
            all_rows.extend(page_rows(page, borders))
    return title, all_rows


def parse_title_date(title, mtime):
    low = title.lower()
    wd = next((i for i, w in enumerate(WEEKDAY_STEMS) if w in low), None)
    m = re.search(r"(\d{1,2})\s+(" + "|".join(MONTHS) + r")", low)
    if wd is None or not m:
        return None
    day = int(m.group(1))
    month = MONTHS.index(m.group(2)) + 1
    base = datetime.fromtimestamp(mtime)
    best = None
    for year in (base.year - 1, base.year, base.year + 1):
        try:
            d = date(year, month, day)
        except ValueError:
            continue
        if best is None or abs((d - base.date()).days) < abs((best - base.date()).days):
            best = d
    return best


def split_time(subject):
    m = TIME_RE.match(subject)
    if not m:
        return None, subject
    a, b = m.group(1), m.group(2)
    return a.replace(".", ":") + "-" + b.replace(".", ":"), subject[m.end():].strip()


def flags_of(subject):
    return [name for name, rx in FLAGS if rx.search(subject)]


def build_lessons(rows):
    out = collections.OrderedDict()
    cur_group = None
    prefix = None
    last = None  # (group, lesson)

    for r in rows:
        g, pair, subj, teach, room = r["cells"]

        if g:
            g = clean_group(g)
            if GROUP_DIGITS_RE.match(g) and prefix:
                new = prefix + g
                if prefix in out:
                    out[new] = out.pop(prefix)
                cur_group = new
                prefix = None
            elif GROUP_PREFIX_RE.match(g):
                prefix = g
                cur_group = g
            else:
                prefix = None
                cur_group = g

        # У экзамена в графе номера пары может стоять только время начала.
        # Сохраняем его как особый режим: номер пары и время окончания неизвестны.
        start = START_TIME_RE.fullmatch(pair)
        if start and cur_group and subj:
            lesson = {
                "n": 0,
                "subject": f"{int(start.group(1)):02d}:{start.group(2)} {subj}",
                "teacher": teach.rstrip(","),
                "room": room.rstrip(","),
                "flags": flags_of(subj),
            }
            out.setdefault(cur_group, []).append(lesson)
            last = (cur_group, lesson)
            continue

        if pair and PAIR_RE.match(pair) and cur_group:
            n = int(PAIR_RE.match(pair).group(1))
            t, s = split_time(subj)
            lesson = {
                "n": n,
                "subject": s,
                "teacher": teach,
                "room": room,
                "flags": flags_of(s),
            }
            if t:
                lesson["time"] = t
            out.setdefault(cur_group, []).append(lesson)
            last = (cur_group, lesson)
            continue

        if subj and cur_group:
            # продолжение предыдущей строки: предмет, преподаватель, кабинет
            if last is not None and (not g or GROUP_DIGITS_RE.match(g)):
                _, lesson = last
                for field, val in (("subject", subj), ("teacher", teach), ("room", room)):
                    if not val:
                        continue
                    if field == "subject":
                        if TIME_RE.match(val):
                            t, s = split_time(val)
                            lesson["time"] = t
                            val = s
                        lesson["subject"] = (lesson["subject"] + " " + val).strip()
                    elif not lesson.get(field):
                        lesson[field] = val
                    elif val not in lesson[field]:
                        lesson[field] += ", " + val
                lesson["flags"] = flags_of(lesson["subject"])
            elif g and not pair:
                lesson = {
                    "n": 0,
                    "subject": subj,
                    "teacher": teach,
                    "room": room,
                    "flags": flags_of(subj),
                }
                out.setdefault(cur_group, []).append(lesson)
                last = (cur_group, lesson)
    return out


def parse_file(path):
    """PDF -> один день расписания. Возвращает (day, error)."""
    mtime = os.path.getmtime(path)
    title, rows = parse_pdf(path)
    if not rows:
        return None, "в PDF нет текста"
    day_date = parse_title_date(title, mtime)
    if not day_date:
        return None, "не нашёл дату в заголовке"
    groups = build_lessons(rows)
    wd = WEEKDAYS[day_date.weekday()]
    variant = "B" if wd in ("среда", "четверг") else "A"
    bells = BELLS.get(variant, BELLS["A"])

    clean = collections.OrderedDict()
    for g, lessons in groups.items():
        if not g or g.endswith("-"):
            continue
        for les in lessons:
            n = les["n"]
            if "time" not in les and 1 <= n <= len(bells):
                les["time"] = bells[n - 1]
        clean[g] = lessons

    return {
        "date": day_date.isoformat(),
        "weekday": wd,
        "variant": variant,
        "title": title,
        "file": os.path.basename(path),
        "modified": datetime.fromtimestamp(mtime).isoformat(timespec="seconds"),
        "groups": clean,
    }, None


