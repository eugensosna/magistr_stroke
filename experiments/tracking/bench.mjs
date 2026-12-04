// Запуск: node bench.mjs <каталог media> <каталог tasks-vision> <каталог результатів> [секунд=60]
// Піднімає локальний сервер і запускає Chrome, у якому замість вебкамери подається підготовлений кліп.
import http from 'node:http'
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import { spawn } from 'node:child_process'
const [media, mp, out, sec = '60'] = process.argv.slice(2)
fs.mkdirSync(out, { recursive: true })
const here = import.meta.dirname
const types = { '.html': 'text/html', '.mjs': 'text/javascript', '.js': 'text/javascript', '.wasm': 'application/wasm' }
let done
http.createServer((q, r) => {
  const p = new URL(q.url, 'http://x').pathname
  if (p === '/result') { let b = ''; q.on('data', (d) => (b += d)); q.on('end', () => { r.end(); done(JSON.parse(b)) }); return }
  const f = p.startsWith('/mp/') ? path.join(mp, p.slice(4)) : p.startsWith('/media/') ? path.join(media, p.slice(7)) : path.join(here, 'bench.html')
  if (!fs.existsSync(f)) { r.statusCode = 404; return r.end() }
  r.setHeader('Content-Type', types[path.extname(f)] ?? 'application/octet-stream')
  fs.createReadStream(f).pipe(r)
}).listen(8791, '127.0.0.1')
const runs = [['y100', 'GPU', 1], ['y100', 'CPU', 1], ['y70', 'GPU', 1], ['y50', 'GPU', 1], ['y35', 'GPU', 1], ['side', 'GPU', 1],
  ['y100', 'GPU', 2], ['y100', 'CPU', 2], ['y100', 'GPU', 3], ['y100', 'CPU', 3]]
for (const [clip, delegate, rep] of runs) {
  const prof = fs.mkdtempSync(path.join(os.tmpdir(), 'bench-'))
  const res = new Promise((ok) => (done = ok))
  const c = spawn('google-chrome', [`--user-data-dir=${prof}`, '--no-first-run', '--no-default-browser-check', '--window-size=1280,800',
    '--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream', `--use-file-for-fake-video-capture=${path.resolve(media, clip + '.mjpeg')}`,
    '--disable-backgrounding-occluded-windows', '--disable-renderer-backgrounding', ...(process.env.CHROME_ARGS ?? '').split(' ').filter(Boolean),
    `http://127.0.0.1:8791/?clip=${clip}&delegate=${delegate}&s=${sec}`], { stdio: 'ignore' })
  const r = await Promise.race([res, new Promise((ok) => setTimeout(() => ok({ error: 'timeout' }), (+sec + 90) * 1000))])
  c.kill(); await new Promise((ok) => { c.on('exit', ok); setTimeout(ok, 5000) })
  fs.rmSync(prof, { recursive: true, force: true, maxRetries: 5 })
  if (r.error) { console.log(clip, delegate, r.error); continue }
  fs.writeFileSync(path.join(out, `${clip}-${delegate}-${rep}.json`), JSON.stringify({ ...r, rep, loadavg: os.loadavg() }))
  if (r.frames.length < 2) { console.log(clip, delegate, r.renderer, 'замало кадрів'); continue }
  const n = r.frames.length, f = r.frames, dt = f.map((x) => x.dt).sort((a, b) => a - b)
  console.log(clip, delegate, rep, 'load', os.loadavg()[0].toFixed(1), `${r.W}x${r.H}`, `camera ${r.cameraFps}`, 'n', n, 'F', (((n - 1) * 1000) / (f[n - 1].t - f[0].t)).toFixed(1),
    'dt mean', (dt.reduce((a, b) => a + b, 0) / n).toFixed(1), 'p95', dt[Math.floor(n * 0.95)].toFixed(1), 'hand%', ((100 * f.filter((x) => x.lm).length) / n).toFixed(1))
}
process.exit(0)
