/**
 * Kleiner Benchmark: spielt Headless-Spiele mit Python-KIs und gibt Platzierungen und Rechenzeiten aus.
 * Aufruf: npx vite-node tools/bench.ts [anzahl] [ki1,ki2,...]
 */
import { playHeadless } from './lib/headless';
import { PythonProcess } from './lib/pythonHost';

const games = Number(process.argv[2] ?? 6);
const ais = (process.argv[3] ?? 'claudopus,wanderer,hugger').split(',');

const py = new PythonProcess();
const score = new Map<string, { win: number; n: number; ms: number; maxMs: number; errors: number; timeouts: number }>();
const t0 = Date.now();
for (let g = 0; g < games; g++) {
  const order = [...ais].sort(() => Math.random() - 0.5);
  const res = await playHeadless(py, { width: 64, height: 48 }, order.map((aiId) => ({ aiId })), 1000 + g);
  for (const p of res.placements) {
    const ai = order[p.id]!;
    const bot = res.bots[p.id]!;
    const e = score.get(ai) ?? { win: 0, n: 0, ms: 0, maxMs: 0, errors: 0, timeouts: 0 };
    e.win += p.winPercent;
    e.n++;
    e.ms += bot.avgMs;
    e.errors += bot.errors;
    e.timeouts += bot.timeouts;
    e.maxMs = Math.max(e.maxMs, bot.maxMs);
    score.set(ai, e);
    if (bot.lastError) console.log(`  ${ai}: ${bot.lastError}`);
  }
  console.log(`Spiel ${g + 1}: ${res.state.tick} Ticks – ${res.placements.map((p) => `${order[p.id]} ${Math.round(p.winPercent)}%`).join(', ')}`);
}
await py.close();
console.log(`\n${games} Spiele in ${((Date.now() - t0) / 1000).toFixed(1)} s`);
for (const [ai, e] of [...score].sort((a, b) => b[1].win / b[1].n - a[1].win / a[1].n)) {
  console.log(`${ai.padEnd(12)} Ø ${(e.win / e.n).toFixed(1)} %   Ø ${(e.ms / e.n).toFixed(2)} ms/Tick   max ${e.maxMs.toFixed(1)} ms   Timeouts ${e.timeouts}   Fehler ${e.errors}`);
}
