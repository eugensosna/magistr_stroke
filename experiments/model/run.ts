/**
 * Обчислювальні експерименти розділу 3 на реальному коді моделі застосунку (stroke-rehabilitation/frontend/src).
 *
 * Запуск (з каталогу frontend застосунку):
 *   npx vite-node --config <шлях>/experiments/model/vite.config.mjs <шлях>/experiments/model/run.ts <каталог результатів> [каталог записів трекінгу]
 *
 * Синтетична кисть — src/dev/syntheticHand.ts застосунку: 21 точка, кути й відстані відомі точно.
 */
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { syntheticHand, seededRng, type SyntheticHandParams } from '@/dev/syntheticHand'
import { ExerciseEngine } from '@/exercises/engine'
import { buildSeriesReport } from '@/exercises/report'
import { DEFAULT_EXERCISE_SETTINGS, EXERCISES, metricValue } from '@/exercises/definitions'
import { stepRange } from '@/exercises/calibration'
import { HandFilter } from '@/model/handFilter'
import { computeFrameMetrics, DEFAULT_MODEL_CONFIG, toIsotropic, type Vec3 } from '@/model'
import { Staircase, levelThresholds } from '@/model/adaptation'
import type { HandFrame } from '@/types/landmarks'
import type { CalibrationRanges, ControlMetric, ExerciseId } from '@/types/exercise'

const [out, recDir] = process.argv.slice(-2).length === 2 && process.argv.at(-2)!.includes('/') && !process.argv.at(-2)!.endsWith('run.ts')
  ? process.argv.slice(-2)
  : [process.argv.at(-1)!, undefined]
mkdirSync(out, { recursive: true })
const W = 1280
const H = 720
const SIZE = 200 // s, px
const csv = (name: string, rows: (string | number)[][]) => {
  writeFileSync(join(out, name), rows.map((r) => r.join(',')).join('\n') + '\n')
  console.log(`\n== ${name}`)
  rows.forEach((r) => console.log(r.map((v) => (typeof v === 'number' ? +v.toFixed(4) : v)).join('\t')))
}
const avg = (a: number[]) => a.reduce((x, y) => x + y, 0) / a.length
const sd = (a: number[], ddof = 1) => {
  const m = avg(a)
  return Math.sqrt(a.reduce((s, x) => s + (x - m) ** 2, 0) / (a.length - ddof))
}

/** Формула тремтіння J: середнє за точками СКВ положення, віднесене до s */
export function jitter(frames: Vec3[][]): number {
  const s = frames.map((P) => Math.hypot(P[9].x - P[0].x, P[9].y - P[0].y, P[9].z - P[0].z))
  let J = 0
  for (let i = 0; i < 21; i++) {
    const m = { x: avg(frames.map((P) => P[i].x)), y: avg(frames.map((P) => P[i].y)), z: avg(frames.map((P) => P[i].z)) }
    J += Math.sqrt(avg(frames.map((P, n) => ((P[i].x - m.x) ** 2 + (P[i].y - m.y) ** 2 + (P[i].z - m.z) ** 2) / s[n] ** 2)))
  }
  return J / 21
}

// ---------- 0. записи Hand Landmarker (experiments/tracking): швидкодія, виявлення, тремтіння ----------
if (recDir) {
  const rows: (string | number)[][] = [['file', 'n', 'F', 'dt_mean_ms', 'dt_p95_ms', 'hand_pct', 'J_raw', 'J_filtered', 'd2_sd_raw', 'd2_sd_filtered', 'load1']]
  for (const f of readdirSync(recDir).filter((x) => x.endsWith('.json')).sort()) {
    const r = JSON.parse(readFileSync(join(recDir, f), 'utf8'))
    const fr = r.frames as { t: number; dt: number; lm: number[][] | null }[]
    const dts = fr.map((x) => x.dt).sort((a, b) => a - b)
    const filter = new HandFilter(DEFAULT_MODEL_CONFIG.filter, DEFAULT_MODEL_CONFIG.fsm.tLost)
    const raw: Vec3[][] = []
    const flt: Vec3[][] = []
    for (const x of fr) {
      const P = x.lm ? toIsotropic(x.lm.map(([a, b, c]) => ({ x: a, y: b, z: c })), r.W, r.H) : null
      const Q = filter.update(P, x.t / 1000)
      if (P && Q) {
        raw.push(P)
        flt.push(Q)
      }
    }
    const has = raw.length > 60
    const d2 = (fs: Vec3[][]) => sd(fs.map((P) => computeFrameMetrics(P)!.d[2]))
    rows.push([f, fr.length, ((fr.length - 1) * 1000) / (fr.at(-1)!.t - fr[0].t), avg(dts), dts[Math.floor(dts.length * 0.95)],
      (100 * raw.length) / fr.length, has ? jitter(raw) : 'NA', has ? jitter(flt.slice(30)) : 'NA', has ? d2(raw) : 'NA', has ? d2(flt.slice(30)) : 'NA', r.loadavg[0]])
  }
  csv('tracking.csv', rows)
}

type Pose = (t: number) => Omit<SyntheticHandParams, 'W' | 'H' | 'rng' | 'noise'>
/** Кадри з нерівномірними інтервалами 28–42 мс */
function record(pose: Pose, dur: number, noise: number, rng: () => number, size = SIZE): HandFrame[] {
  const frames: HandFrame[] = []
  for (let t = 0; t < dur * 1000; t += 28 + rng() * 14)
    frames.push({ landmarks: syntheticHand({ size, ...pose(t / 1000), W, H, noise, rng }), handedness: 'Right', width: W, height: H, timestamp: t + 1000, source: 'local' })
  return frames
}
const NOISE = 0.01 * SIZE // СКВ шуму координат 0,01 s, як у моделюванні гістерезису в тезах

// ---------- 1. Параметри фільтра: тремтіння нерухомої кисті й запізнення під час руху ----------
{
  const rows: (string | number)[][] = [['fcMin', 'beta', 'J_static', 'lag_ms', 'amp_loss_pct']]
  const f0 = 0.5 // Гц, щипковий рух
  const amount = (t: number) => (1 - Math.cos(2 * Math.PI * f0 * t)) / 2
  const still = record(() => ({ flex: { 2: 0.3 } }), 30, NOISE, seededRng(11))
  const move = record((t) => ({ thumbTo: { k: 2, amount: amount(t) } }), 30, NOISE, seededRng(12))
  const truth = (t: number) => computeFrameMetrics(toIsotropic(syntheticHand({ size: SIZE, W, H, thumbTo: { k: 2, amount: amount(t) } }), W, H))!.d[2]
  const run = (fs: HandFrame[], fcMin: number, beta: number) => {
    const flt = new HandFilter({ fcMin, beta, dCutoff: 1 }, 1)
    return fs.map((f) => flt.update(toIsotropic(f.landmarks!, W, H), f.timestamp / 1000)!).slice(60)
  }
  const ts = move.map((f) => f.timestamp / 1000 - 1).slice(60)
  const full = truth(0) - truth(1 / f0 / 2)
  const measure = (static_: Vec3[][], moving: Vec3[][]) => {
    const x = moving.map((P) => computeFrameMetrics(P)!.d[2])
    // запізнення — зсув істинного сигналу, за якого середньоквадратична різниця найменша
    let best = { lag: 0, e: Infinity }
    for (let lag = -20; lag <= 400; lag += 2) {
      const tr = ts.map((t) => truth(t - lag / 1000))
      const mx = avg(x), mt = avg(tr)
      const k = x.reduce((a, v, i) => a + (v - mx) * (tr[i] - mt), 0) / tr.reduce((a, v) => a + (v - mt) ** 2, 0)
      const e = x.reduce((a, v, i) => a + (v - mx - k * (tr[i] - mt)) ** 2, 0)
      if (e < best.e) best = { lag, e }
    }
    const per = 2
    const amps: number[] = []
    for (let c = 2; c < 14; c++) {
      const w = x.filter((_, i) => ts[i] >= c * per && ts[i] < (c + 1) * per)
      amps.push(Math.max(...w) - Math.min(...w))
    }
    return [jitter(static_), best.lag, 100 * (1 - avg(amps) / full)]
  }
  const raw = (fs: HandFrame[]) => fs.map((f) => toIsotropic(f.landmarks!, W, H)).slice(60)
  rows.push(['none', 'none', ...measure(raw(still), raw(move))])
  for (const fcMin of [0.5, 1, 2]) for (const beta of [0, 0.001, 0.003, 0.01, 0.03, 0.1]) rows.push([fcMin, beta, ...measure(run(still, fcMin, beta), run(move, fcMin, beta))])
  csv('filter.csv', rows)
}

// ---------- 2. Гістерезис: кисть утримується поблизу θ_g ----------
{
  const rows: (string | number)[][] = [['filter', 'h', 'entries_per_attempt', 'success_pct', 'attempts']]
  const cal: CalibrationRanges = { Phi2: { xr: 0, xg: (255 * Math.PI) / 180, unavailable: false } }
  const def = { ...EXERCISES.isolatedFinger }
  for (const filtered of [false, true])
    for (const h of [0, 0.04, 0.08, 0.12]) {
      const rng = seededRng(21)
      let entries = 0, ok = 0
      const N = 200
      for (let i = 0; i < N; i++) {
        // рівень 5: θ_g = 0,70, t_h = 1,1 с, T_max = 6 с; утримання на u = 0,71
        const fs = record((t) => ({ flex: { 2: t < 0.5 ? 0 : 0.71 * Math.min(1, (t - 0.5) / 0.5) } }), 7.5, NOISE, rng)
        const e = new ExerciseEngine(def, cal, { settings: DEFAULT_EXERCISE_SETTINGS, startLevel: 5, target: 2,
          config: { fsm: { hysteresis: h }, filter: filtered ? {} : { fcMin: 1e6 } } })
        let done = false
        for (const f of fs) for (const ev of e.process(f).events) {
          if (done) continue
          if (ev.type === 'goalReached') entries++
          if (ev.type === 'success') { ok++; done = true }
          if (ev.type === 'fail') done = true
        }
      }
      rows.push([filtered ? '1euro' : 'none', h, entries / N, (100 * ok) / N, N])
    }
  csv('hysteresis.csv', rows)
}

// ---------- 3. Правило «два вгору — один вниз»: модельний пацієнт ----------
{
  const rows: (string | number)[][] = [['ability_L50', 'start', 'success_pct_after20', 'mean_level_after20', 'L707', 'attempts_to_level', 'runs']]
  const p = DEFAULT_MODEL_CONFIG.levels
  const slope = 1 // логістична крива: P(успіх) = 1/(1+exp((L − L50)/slope))
  for (const L50 of [3, 5, 7]) {
    const rng = seededRng(31)
    const R = 2000
    let s = 0, n = 0, lv = 0, reach = 0
    const L707 = L50 - slope * Math.log(Math.SQRT1_2 / (1 - Math.SQRT1_2))
    for (let r = 0; r < R; r++) {
      const st = new Staircase(1, p)
      let first = 0
      for (let i = 1; i <= 100; i++) {
        const L = st.level
        if (!first && L >= Math.floor(L707)) first = i
        const win = rng() < 1 / (1 + Math.exp((L - L50) / slope))
        if (i > 20) { s += win ? 1 : 0; lv += L; n++ }
        st.record(win)
      }
      reach += first
    }
    rows.push([L50, 1, (100 * s) / n, lv / n, L707, reach / R, R])
  }
  csv('staircase.csv', rows)
  console.log('рівні', [1, 5, 10].map((L) => levelThresholds(L, p)))
}

// ---------- 4. Відтворюваність показників: той самий рух у різних умовах знімання ----------
{
  const cycle = (t: number, T: number) => { // 25 % спокій, 20 % рух, 35 % утримання, 20 % повернення
    const c = (t % T) / T
    return c < 0.25 ? 0 : c < 0.45 ? (c - 0.25) / 0.2 : c < 0.8 ? 1 : 1 - (c - 0.8) / 0.2
  }
  const T = 4
  const cases: { id: ExerciseId; metric: ControlMetric; target: 2 | null; pose: (a: number) => SyntheticHandParams }[] = [
    { id: 'pinch', metric: 'd2', target: null, pose: (a) => ({ thumbTo: { k: 2, amount: 0.9 * a } }) },
    { id: 'openClose', metric: 'O', target: null, pose: (a) => ({ flex: { 1: 1 - a, 2: 1 - a, 3: 1 - a, 4: 1 - a, 5: 1 - a } }) },
    { id: 'isolatedFinger', metric: 'Phi2', target: 2, pose: (a) => ({ flex: { 2: 0.8 * a, 3: 0.15 * a } }) },
  ]
  const rows: (string | number)[][] = [['exercise', 'quantity', 'truth', 'mean', 'bias_pct', 'R_pct', 'sessions']]
  for (const c of cases) {
    const rng = seededRng(41)
    const vals: Record<string, number[]> = {}
    const add = (k: string, v: number | null) => { if (v !== null) (vals[k] ??= []).push(v) }
    const ideal = [0, 1].map((a) => metricValue(computeFrameMetrics(toIsotropic(syntheticHand({ size: SIZE, W, H, ...c.pose(a) }), W, H))!, c.metric))
    for (let k = 0; k < 30; k++) {
      // умови сеансу: відстань до камери (s = 120…260 px), поворот у площині кадру ±20°, положення в кадрі
      const size = 120 + 140 * rng()
      const rotation = ((rng() * 40 - 20) * Math.PI) / 180
      const cx = 0.42 + 0.16 * rng()
      const common = { size, rotation, cx, cy: 0.8 }
      const noise = 0.01 * size
      const metrics = (fs: HandFrame[]) => {
        const flt = new HandFilter(DEFAULT_MODEL_CONFIG.filter, 1)
        return fs.map((f) => computeFrameMetrics(flt.update(toIsotropic(f.landmarks!, W, H), f.timestamp / 1000)!)!)
      }
      const rest = metrics(record(() => ({ ...c.pose(0), ...common }), 5, noise, rng))
      const step = metrics(record((t) => ({ ...c.pose(cycle(t, 2.5)), ...common }), 5, noise, rng))
      const range = stepRange(c.metric, rest, step, DEFAULT_MODEL_CONFIG.calibration)!
      const cal: CalibrationRanges = { [c.metric]: range }
      const fs = record((t) => ({ ...c.pose(cycle(t, T)), ...common }), T * 10 + 1, noise, rng)
      const e = new ExerciseEngine(EXERCISES[c.id], cal, { settings: DEFAULT_EXERCISE_SETTINGS, startLevel: 1, target: c.target })
      fs.forEach((f) => e.process(f))
      const r = buildSeriesReport({ definition: EXERCISES[c.id], repetitions: e.repetitions, calibration: cal, startLevel: 1, endLevel: e.level,
        startedAt: new Date(0), seriesStartT: 0, frameStats: e.frameStats(), isolationEps: e.config.isolationEps })
      add('attempts', r.attempts)
      add('successes', r.successes)
      add('amplitude', r.meanAmplitude)
      add('frequency', r.frequencyHz)
      add('V', r.rhythmCvPct)
      add('isolation', r.meanIsolation)
      add('range', Math.abs(range.xg - range.xr) * (c.metric === 'Phi2' ? 180 / Math.PI : 1))
    }
    const deg = c.metric === 'Phi2' ? 180 / Math.PI : 1
    const A = Math.abs(ideal[1] - ideal[0]) * deg
    const truth: Record<string, number> = { attempts: 10, successes: 10, amplitude: A, range: A, frequency: 1 / T, V: 0, isolation: 1 - (0.15 / 0.8) / 4 }
    for (const [k, v] of Object.entries(vals))
      rows.push([c.id, k, truth[k], avg(v), truth[k] ? 100 * (avg(v) / truth[k] - 1) : 'NA', (100 * sd(v)) / Math.abs(avg(v)), v.length])
  }
  csv('repeatability.csv', rows)
}

// ---------- 5. Час обчислень моделі на кадр ----------
{
  const fs = record((t) => ({ flex: { 2: (1 - Math.cos(t)) / 2 } }), 600, NOISE, seededRng(51))
  const cal: CalibrationRanges = { Phi2: { xr: 0.2, xg: 3, unavailable: false } }
  const e = new ExerciseEngine(EXERCISES.isolatedFinger, cal, { settings: DEFAULT_EXERCISE_SETTINGS, startLevel: 3, target: 2 })
  const d = fs.map((f) => { const a = performance.now(); e.process(f); return performance.now() - a }).slice(1000).sort((a, b) => a - b)
  csv('cost.csv', [['frames', 'mean_ms', 'p95_ms', 'max_ms'], [d.length, avg(d), d[Math.floor(0.95 * d.length)], d.at(-1)!]])
}
