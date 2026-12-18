import { spawnSync } from 'node:child_process';
import { readdirSync } from 'node:fs';
import { afterAll, describe, expect, it } from 'vitest';
import { encodeCells } from '../src/ai/protocol';
import { CELL_TRAIL, CELL_WALL, createGame, step } from '../src/engine';
import { playHeadless } from '../tools/lib/headless';
import { AIS_DIR, PYTHON_DIR, PythonProcess } from '../tools/lib/pythonHost';

const python = process.env.PYTHON ?? 'python3';
const allAis = readdirSync(AIS_DIR)
  .filter((f) => f.endsWith('.py'))
  .map((f) => f.replace(/\.py$/, ''));

describe('Python-API', () => {
  it('besteht die Python-Unittests', () => {
    const r = spawnSync(python, ['-m', 'unittest', 'discover', '-s', 'tests'], { cwd: PYTHON_DIR, encoding: 'utf8' });
    expect(r.stderr).toMatch(/OK/);
    expect(r.status).toBe(0);
  });
});

describe('Protokoll', () => {
  it('kodiert Zellen wie dokumentiert', () => {
    const g = createGame({ width: 20, height: 15, items: 'off' }, [
      { name: 'A', color: '#fff', kind: 'ai' },
      { name: 'B', color: '#fff', kind: 'ai' },
    ], 1);
    const a = g.snakes[0]!;
    const b = g.snakes[1]!;
    g.grid.kind[0] = CELL_WALL;
    g.grid.kind[1] = CELL_TRAIL;
    g.grid.owner[1] = 1;
    const cells = encodeCells(g);
    expect(cells[0]).toBe(1);
    expect(cells[1]).toBe(2 + 1);
    expect(cells[a.y * 20 + a.x]).toBe(2);
    expect(cells[b.y * 20 + b.x]).toBe(3);
    expect(cells[5 * 20 + 5]).toBe(0);
    step(g, []);
  });
});

describe('Headless-Spiele mit allen KIs', () => {
  const py = new PythonProcess(python);
  afterAll(() => py.close());

  it(`findet KIs in ais/ (${allAis.join(', ')})`, () => {
    expect(allAis).toContain('claudopus');
    expect(allAis.length).toBeGreaterThanOrEqual(3);
  });

  it('spielt Spiele ohne KI-Fehler bis zum Ende', async () => {
    for (let seed = 1; seed <= 3; seed++) {
      const res = await playHeadless(
        py,
        { width: 48, height: 36, items: 'frequent', suddenDeath: { enabled: true, startSeconds: 60 } },
        [...allAis, 'claudopus'].map((aiId) => ({ aiId })),
        seed,
      );
      expect(res.state.status).toBe('over');
      for (const bot of res.bots) {
        expect(bot.errors, `${bot.aiId}: ${bot.lastError}`).toBe(0);
        expect(bot.avgMs).toBeLessThan(40);
        // Budget nach Formel: 6 KIs bei 85 ms => Minimum 10 ms, steigt, wenn KIs ausscheiden
        expect(bot.avgBudgetMs).toBeGreaterThanOrEqual(10);
        expect(bot.avgBudgetMs).toBeLessThanOrEqual(50);
        expect(bot.moves).toBeGreaterThan(0);
      }
      expect(res.actions).toHaveLength(res.state.tick);
    }
  }, 120_000);

  it('Replays: gleicher Seed + aufgezeichnete Aktionen ergeben dasselbe Spiel', async () => {
    const config = { width: 40, height: 30, items: 'frequent' as const };
    const res = await playHeadless(py, config, [{ aiId: 'claudopus' }, { aiId: 'wanderer' }], 42);
    const replay = createGame(
      config,
      res.state.snakes.map((s) => ({ name: s.name, color: s.color, kind: 'ai' as const, aiId: s.aiId })),
      42,
    );
    for (const a of res.actions) step(replay, a);
    expect(replay.tick).toBe(res.state.tick);
    expect(replay.snakes.map((s) => [s.deathTick, s.deathCause])).toEqual(
      res.state.snakes.map((s) => [s.deathTick, s.deathCause]),
    );
  }, 60_000);
});
