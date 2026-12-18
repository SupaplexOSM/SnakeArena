/**
 * Headless-KI-Turnier. Spielt Spiele mit allen KIs aus ais/ und schreibt die Statistik.
 *
 *   npx vite-node tools/tournament.ts -- --minutes 45 --data data
 *   npm run tournament -- --games 20            (schneller Probelauf nach public/data)
 *
 * Optionen: --minutes N, --games N, --workers N, --data DIR, --min-players N, --max-players N,
 *           --ais a,b,c, --time-limit MS (festes Zeitbudget pro Zug statt der Formel in src/ai/timeBudget.ts)
 */
import path from 'node:path';
import { ensureDir, runTournament } from './lib/tournament';

function arg(name: string): string | undefined {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? process.argv[i + 1] : undefined;
}
const num = (name: string) => (arg(name) !== undefined ? Number(arg(name)) : undefined);

const dataDir = path.resolve(arg('data') ?? 'public/data');
const minutes = num('minutes');
const games = num('games');
if (minutes === undefined && games === undefined) {
  console.error('Bitte --minutes oder --games angeben.');
  process.exit(1);
}
ensureDir(dataDir);

const summary = await runTournament({
  dataDir,
  minutes,
  maxGames: games,
  workers: num('workers'),
  minPlayers: num('min-players'),
  maxPlayers: num('max-players'),
  ais: arg('ais')?.split(','),
  timeLimitMs: num('time-limit'),
  log: (m) => console.log(m),
});
if (summary.games === 0) {
  console.error('Es wurde kein Spiel beendet.');
  process.exit(1);
}
