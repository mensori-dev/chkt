#!/usr/bin/env python
# -*- coding: utf-8 -*-
"""Скачивает woff2 (латиница + кириллица) для страницы сравнения шрифтов."""
import os
import urllib.request

OUT = os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "variants", "fonts")
os.makedirs(OUT, exist_ok=True)

FAMILIES = {
    "golos-text": ("Golos Text", [400, 500, 600, 700]),
    "unbounded": ("Unbounded", [400, 600, 700]),
    "ibm-plex-sans": ("IBM Plex Sans", [400, 500, 600]),
    "ibm-plex-mono": ("IBM Plex Mono", [400, 500]),
    "onest": ("Onest", [400, 500, 600, 700]),
    "pt-serif": ("PT Serif", [400, 700]),
}

BASE = "https://cdn.jsdelivr.net/npm/@fontsource/{slug}/files/{slug}-{subset}-{weight}-normal.woff2"

RANGES = {
    "cyrillic": "U+0301, U+0400-045F, U+0490-0491, U+04B0-04B1, U+2116",
    "latin": ("U+0000-00FF, U+0131, U+0152-0153, U+02BB-02BC, U+02C6, U+02DA, "
              "U+02DC, U+0304, U+0308, U+0329, U+2000-206F, U+20AC, U+2122, "
              "U+2191, U+2193, U+2212, U+2215, U+FEFF, U+FFFD"),
}

faces = []
for slug, (name, weights) in FAMILIES.items():
    for weight in weights:
        for subset in ("latin", "cyrillic"):
            url = BASE.format(slug=slug, subset=subset, weight=weight)
            fname = "%s-%d-%s.woff2" % (slug, weight, subset)
            path = os.path.join(OUT, fname)
            if not os.path.isfile(path):
                try:
                    with urllib.request.urlopen(url, timeout=30) as r:
                        data = r.read()
                    open(path, "wb").write(data)
                    print("ok", fname, len(data))
                except Exception as e:
                    print("skip", fname, e)
                    continue
            if not os.path.isfile(path):
                print("нет файла", fname)
                continue
            faces.append((name, weight, subset, fname))

lines = ["/* сгенерировано tools/fonts.py */"]
for name, weight, subset, fname in faces:
    lines.append('@font-face{font-family:"%s";font-style:normal;font-weight:%d;'
                 'font-display:swap;src:url("fonts/%s") format("woff2");'
                 'unicode-range:%s;}' % (name, weight, fname, RANGES[subset]))

css = os.path.join(os.path.dirname(OUT), "fonts.css")
open(css, "w", encoding="utf-8").write("\n".join(lines) + "\n")
print("готово:", len(faces), "файлов,", css)
