// Конфігурація для run.ts: корінь — каталог frontend застосунку (поточний), код експерименту лежить поза ним
export default {
  resolve: { alias: { '@': process.cwd() + '/src' } },
  server: { fs: { strict: false }, watch: null },
}
