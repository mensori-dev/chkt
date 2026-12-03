import os

root = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
src = open(os.path.join(root, "variants", "fonts.css"), encoding="utf-8").read().splitlines()
keep = [l for l in src if "Golos Text" in l or "Unbounded" in l]
head = "/* локальные шрифты приложения: Golos Text + Unbounded */"
open(os.path.join(root, "fonts.css"), "w", encoding="utf-8").write(head + "\n" + "\n".join(keep) + "\n")
print("строк:", len(keep))
