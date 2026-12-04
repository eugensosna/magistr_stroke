"""Графік вибору параметрів фільтра 1€. Запуск: uv run --with matplotlib images/src/filter-tuning.py
Дані: filter-tuning.csv (копія experiments/results/filter.csv, генерується experiments/model/run.ts)."""
import csv
from pathlib import Path

import matplotlib

matplotlib.use("Agg")
import matplotlib.pyplot as plt

here = Path(__file__).parent
rows = [r for r in csv.DictReader(open(here / "filter-tuning.csv")) if r["fcMin"] != "none"]
plt.rcParams.update({"font.family": "serif", "font.serif": ["Liberation Serif", "Times New Roman"], "font.size": 13})
fig, ax = plt.subplots(1, 2, figsize=(10, 4.2))
names = ["0", "0,001", "0,003", "0,01", "0,03", "0,1"]
fmt = matplotlib.ticker.FuncFormatter(lambda v, _: f"{v:g}".replace(".", ","))
for fc, ls, mk in (("0.5", ":", "s"), ("1", "-", "o"), ("2", "--", "^")):
    rs = [r for r in rows if r["fcMin"] == fc]
    for a, key in zip(ax, ("J_static", "lag_ms")):
        a.plot(range(6), [float(r[key]) for r in rs], color="black", ls=ls, marker=mk, mfc="white",
               label=f"$f_{{c,min}}$ = {fc.replace('.', ',')} Гц")
for a, t in zip(ax, ("Тремтіння J, частки s", "Запізнення, мс")):
    a.set_xticks(range(6), names)
    a.set_xlabel("Коефіцієнт β")
    a.set_ylabel(t)
    a.set_ylim(bottom=0)
    a.yaxis.set_major_formatter(fmt)
    a.grid(color="0.85")
    a.legend()
fig.tight_layout()
fig.savefig(here.parent / "filter-tuning.png", dpi=200)
