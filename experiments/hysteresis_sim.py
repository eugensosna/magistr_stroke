# /// script
# requires-python = ">=3.10"
# dependencies = ["numpy>=1.26"]
# ///
"""Синтетична перевірка гістерезису скінченного автомата вправи (сценарій 5, табл. 4 статті).

Модель:
  * кисть — тривимірна кінематична модель з 21 ключовою точкою, нормована так, що s = |P9 - P0| = 1;
  * вправа — згинання вказівного пальця; показник x = Φ2 (сума кутів МФС, ПМФС, ДМФС),
    калібрування x_r = 0°, x_g = 240°, отже u = Φ2 / 240° (формула 13);
  * задане (істинне) положення: кути суглобів = u_true · (80°, 100°, 60°);
  * шум координат — нормальний, окремий для кожної точки й осі, плавний у часі:
    AR(1)-процес n_t = ρ·n_{t-1} + sqrt(1-ρ²)·σ·ε_t, стаціонарне СКВ = σ;
  * фільтр 1€ не застосовується;
  * автомат: Очікування → Рух (u > θr) → Утримання (u ≥ θg) → Рух (u < θg − h);
    успіх, якщо τ ≥ t_h; невдача, якщо від початку спроби минуло T_max.

Запуск:  uv run experiments/hysteresis_sim.py [--fps 30 --rho 0.7 --seed 2026 ...]
"""

import argparse

import numpy as np

# Довжини фаланг (проксимальна, середня, дистальна) у частках s, x-зміщення п'ясткових суглобів.
FINGERS = {  # індекс пальця k: (номер МФС-точки, x MCP, довжини фаланг)
    2: (5, -0.30, (0.45, 0.25, 0.20)),
    3: (9, 0.00, (0.50, 0.30, 0.22)),
    4: (13, 0.25, (0.45, 0.28, 0.20)),
    5: (17, 0.45, (0.35, 0.22, 0.18)),
}
INDEX_ANGLES_MAX = np.radians([80.0, 100.0, 60.0])  # сума 240°


def hand_points(u_index: float) -> np.ndarray:
    """21 точка кисті; вказівний палець зігнутий на u_index · (80°,100°,60°), решта випрямлені."""
    p = np.zeros((21, 3))
    # великий палець — нерухомий ланцюг у площині долоні
    for i, (x, y) in enumerate([(-0.25, 0.25), (-0.45, 0.45), (-0.60, 0.62), (-0.72, 0.78)], start=1):
        p[i] = (x, y, 0.0)
    for k, (base, x0, lengths) in FINGERS.items():
        mcp = np.array([x0, np.sqrt(1.0 - x0**2) if k != 3 else 1.0, 0.0])
        p[base] = mcp
        angles = INDEX_ANGLES_MAX * u_index if k == 2 else np.zeros(3)
        direction = mcp / np.linalg.norm(mcp)  # напрям пальця — від зап'ястка через МФС
        theta = 0.0
        cur = mcp
        for j in range(3):
            theta += angles[j]  # згинання навколо осі, перпендикулярної до пальця, у бік −z
            seg = lengths[j] * (np.cos(theta) * direction + np.sin(theta) * np.array([0.0, 0.0, -1.0]))
            cur = cur + seg
            p[base + j + 1] = cur
    return p


def joint_angle(a, b, c) -> float:
    """Формула (5): φ = π − arccos(...)."""
    v1, v2 = a - b, c - b
    cosv = np.dot(v1, v2) / (np.linalg.norm(v1) * np.linalg.norm(v2))
    return np.pi - np.arccos(np.clip(cosv, -1.0, 1.0))


def index_flexion(p: np.ndarray) -> float:
    """Формула (6) для k = 2: Φ2 = φ(МФС) + φ(ПМФС) + φ(ДМФС)."""
    return joint_angle(p[0], p[5], p[6]) + joint_angle(p[5], p[6], p[7]) + joint_angle(p[6], p[7], p[8])


def run_trial(rng, h, a) -> tuple[bool, int]:
    """Одна спроба. Повертає (зараховано, кількість входів у «Утримання»)."""
    dt = 1.0 / a.fps
    x_r, x_g = 0.0, INDEX_ANGLES_MAX.sum()
    noise = rng.normal(0.0, a.sigma, (21, 3))  # стаціонарний початковий стан AR(1)
    k_rho = np.sqrt(1.0 - a.rho**2)
    state, t, t_start, tau, entries = "WAIT", 0.0, None, 0.0, 0
    n_frames = int(round((a.ramp + a.t_max + 1.0) / dt))
    for n in range(n_frames):
        t = n * dt
        u_true = a.u_hold * min(1.0, t / a.ramp)
        noise = a.rho * noise + k_rho * rng.normal(0.0, a.sigma, (21, 3))
        x = index_flexion(hand_points(u_true) + noise)
        u = min(1.0, max(0.0, (x - x_r) / (x_g - x_r)))  # формула (13)

        if state == "WAIT":
            if u > a.theta_r:
                state, t_start = "MOVE", t
        elif state == "MOVE":
            if u >= a.theta_g:
                state, tau, entries = "HOLD", 0.0, entries + 1
        elif state == "HOLD":
            if u < a.theta_g - h:
                state = "MOVE"
            else:
                tau += dt
                if tau >= a.t_h - 1e-9:
                    return True, entries
        if t_start is not None and t - t_start >= a.t_max:
            return False, entries
    return False, entries


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--fps", type=float, default=30.0, help="частота кадрів, кадр/с")
    ap.add_argument("--sigma", type=float, default=0.01, help="СКВ шуму координат, у частках s")
    ap.add_argument("--rho", type=float, default=0.7, help="коефіцієнт AR(1) між сусідніми кадрами (0 — білий шум)")
    ap.add_argument("--u-hold", type=float, default=0.82, help="задане положення утримання u")
    ap.add_argument("--theta-r", type=float, default=0.2)
    ap.add_argument("--theta-g", type=float, default=0.8)
    ap.add_argument("--t-h", type=float, default=1.0, help="необхідний час утримання, с")
    ap.add_argument("--t-max", type=float, default=3.0, help="максимальний час спроби, с")
    ap.add_argument("--ramp", type=float, default=0.5, help="тривалість руху до цілі, с")
    ap.add_argument("--trials", type=int, default=200)
    ap.add_argument("--seed", type=int, default=2026)
    ap.add_argument("--h", type=float, nargs="+", default=[0.0, 0.05, 0.1])
    a = ap.parse_args()

    # контроль: без шуму Φ2 = 240° при u = 1
    assert abs(np.degrees(index_flexion(hand_points(1.0))) - 240.0) < 1e-6
    assert abs(np.linalg.norm(hand_points(0.0)[9] - hand_points(0.0)[0]) - 1.0) < 1e-12

    print(f"fps={a.fps:g}  sigma={a.sigma:g}s  rho={a.rho:g}  u={a.u_hold:g}  θg={a.theta_g:g}  "
          f"t_h={a.t_h:g} с  T_max={a.t_max:g} с  спроб={a.trials}  seed={a.seed}")
    print(f"{'h':>6} {'входів в Утримання (сер.)':>27} {'зараховано, %':>15}")
    for h in a.h:
        rng = np.random.default_rng(a.seed)  # однакові реалізації шуму для всіх h
        res = [run_trial(rng, h, a) for _ in range(a.trials)]
        ok = np.mean([r[0] for r in res]) * 100
        ent = np.mean([r[1] for r in res])
        print(f"{h:>6.2f} {ent:>27.1f} {ok:>15.0f}")


if __name__ == "__main__":
    main()
