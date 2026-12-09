"""Собирает exams.json из PDF расписания экзаменов.

PDF лежит на сайте техникума и обновляется учебной частью. Таблица одна и та же:
группа, дисциплина, преподаватель, консультация, дата, аудитория, время.
Группа заполнена только в первой строке блока, дальше идут строки без неё.

Запуск:
    python tools/exams.py            # собрать exams.json
    python tools/exams.py --check    # только проверить, ничего не писать
"""

import json
import re
import sys
from datetime import datetime, timedelta, timezone
from pathlib import Path

import pdfplumber

ROOT = Path(__file__).resolve().parent.parent
SRC = ROOT / "data" / "ekzameny.pdf"
OUT = ROOT / "exams.json"

MONTHS = {
    "января": 1, "февраля": 2, "марта": 3, "апреля": 4, "мая": 5, "июня": 6,
    "июля": 7, "августа": 8, "сентября": 9, "октября": 10, "ноября": 11, "декабря": 12,
}

GROUP_RE = re.compile(r"^[А-ЯЁA-Z][А-ЯЁA-Zа-яё-]*-\d{1,2}$", re.I)
DATE_RE = re.compile(r"(\d{1,2})\s+([а-яё]+)", re.I)
TIME_RE = re.compile(r"(\d{1,2})\s*[-.:]\s*(\d{2})")
NUM_RE = re.compile(r"^\s*\d+\s*[.)]\s*")


def clean(s):
    if s is None:
        return ""
    return re.sub(r"\s+", " ", str(s).replace("\n", " ")).strip()


def parse_date(value, year):
    m = DATE_RE.search(clean(value))
    if not m:
        return ""
    day = int(m.group(1))
    month = MONTHS.get(m.group(2).lower())
    if not month:
        return ""
    # Учебный год: сентябрь–декабрь это первый год, январь–июль уже следующий.
    y = year + 1 if month <= 7 else year
    try:
        return f"{y:04d}-{month:02d}-{day:02d}"
    except ValueError:
        return ""


def parse_time(value):
    m = TIME_RE.search(clean(value))
    if not m:
        return ""
    return f"{int(m.group(1)):02d}:{int(m.group(2)):02d}"


def parse_rooms(value):
    parts = [clean(p) for p in re.split(r"[/,;\n]", str(value or ""))]
    parts = [p for p in parts if p and p != "-"]
    return ", ".join(parts)


def parse_subject(value):
    text = clean(value)
    return NUM_RE.sub("", text).strip()


def parse_teacher(value):
    parts = [clean(p) for p in str(value or "").split("\n")]
    parts = [p for p in parts if p]
    return ", ".join(parts)


def read_rows(pdf):
    for page in pdf.pages:
        for table in page.extract_tables():
            for row in table:
                if not row:
                    continue
                joined = " ".join(clean(c) for c in row)
                if "Дисциплина" in joined and "Группа" in joined:
                    continue
                yield row


def build(pdf_path=SRC):
    with pdfplumber.open(pdf_path) as pdf:
        head = (pdf.pages[0].extract_text() or "")
        year_match = re.search(r"(20\d{2})\s*[-–]\s*(20\d{2})", head)
        year = int(year_match.group(1)) if year_match else datetime.now().year

        entries = []
        group = ""
        last = None
        for row in read_rows(pdf):
            raw = ["" if c is None else str(c) for c in row]
            cells = [clean(c) for c in raw]
            # В таблице бывает семь колонок, но порядок устойчивый.
            group_cell = cells[0] if len(cells) > 0 else ""
            subject_cell = cells[1] if len(cells) > 1 else ""
            teacher_cell = raw[2] if len(raw) > 2 else ""
            consult_cell = cells[3] if len(cells) > 3 else ""
            date_cell = cells[4] if len(cells) > 4 else ""
            room_cell = raw[5] if len(raw) > 5 else ""
            time_cell = cells[6] if len(cells) > 6 else ""

            if group_cell:
                if GROUP_RE.match(group_cell):
                    group = group_cell
                else:
                    # Не группа, а обрывок названия с прошлой страницы.
                    if last and not date_cell:
                        last["subject"] = (last["subject"] + " " + clean(subject_cell)).strip()
                        continue

            date = parse_date(date_cell, year)
            subject = parse_subject(subject_cell)
            if not date:
                # Продолжение ячейки, которую PDF разорвал между страницами.
                if last and not group_cell and subject:
                    last["subject"] = (last["subject"] + " " + subject).strip()
                continue
            if not group or not subject:
                continue

            entry = {
                "group": group,
                "date": date,
                "time": parse_time(time_cell),
                "subject": subject,
                "teacher": parse_teacher(teacher_cell),
                "room": parse_rooms(room_cell),
            }
            consult = clean(consult_cell)
            if consult:
                entry["consult"] = consult
            entries.append(entry)
            last = entry

    entries.sort(key=lambda e: (e["date"], e["time"], e["group"], e["subject"]))
    source = "https://21chkt.ru/sites/default/files/files/studentu/raspisanie_ekzamenov_1_polugodie.pdf"
    now = datetime.now(timezone(timedelta(hours=3)))
    return {
        "generatedAt": now.isoformat(timespec="seconds"),
        "source": source,
        "period": "1 полугодие " + str(year) + "-" + str(year + 1),
        "entries": entries,
    }


def check(doc):
    entries = doc["entries"]
    if len(entries) < 40:
        raise SystemExit("слишком мало экзаменов: " + str(len(entries)))
    groups = {e["group"] for e in entries}
    if len(groups) < 10:
        raise SystemExit("слишком мало групп: " + str(len(groups)))
    for e in entries:
        if not re.fullmatch(r"\d{4}-\d{2}-\d{2}", e["date"]):
            raise SystemExit("битая дата: " + repr(e))
        if not e["subject"] or not e["group"]:
            raise SystemExit("пустая запись: " + repr(e))
    return len(entries), len(groups)


def main():
    if not SRC.exists():
        raise SystemExit("нет файла " + str(SRC))
    doc = build()
    count, groups = check(doc)
    if "--check" in sys.argv:
        print("ok:", count, "экзаменов,", groups, "групп")
        return
    OUT.write_text(json.dumps(doc, ensure_ascii=False, indent=1) + "\n", encoding="utf-8")
    print("записал", OUT, ":", count, "экзаменов,", groups, "групп")


if __name__ == "__main__":
    main()
