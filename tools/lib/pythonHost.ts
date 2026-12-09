import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
export const PYTHON_DIR = path.join(ROOT, 'python');
export const AIS_DIR = path.join(ROOT, 'ais');

/**
 * Startet `python/runner.py` als Prozess (CPython) und spricht das JSON-Zeilen-Protokoll.
 * Für Tests und die Headless-Turniere.
 */
export class PythonProcess {
  private readonly proc: ChildProcessWithoutNullStreams;
  private readonly pending: ((line: string) => void)[] = [];
  private stderr = '';
  private closed = false;

  constructor(pythonBin = process.env.PYTHON ?? 'python3') {
    this.proc = spawn(pythonBin, ['-u', path.join(PYTHON_DIR, 'runner.py')], {
      cwd: PYTHON_DIR,
      env: { ...process.env, PYTHONPATH: PYTHON_DIR, PYTHONDONTWRITEBYTECODE: '1' },
    });
    createInterface({ input: this.proc.stdout }).on('line', (line) => this.pending.shift()?.(line));
    this.proc.stderr.on('data', (d: Buffer) => {
      this.stderr = (this.stderr + d.toString()).slice(-4000);
    });
    this.proc.on('close', () => {
      this.closed = true;
    });
  }

  /** Letzte Ausgaben der KIs (print) und Python-Fehler. */
  get log(): string {
    return this.stderr;
  }

  request<T = Record<string, unknown>>(msg: Record<string, unknown>): Promise<T> {
    if (this.closed) return Promise.reject(new Error(`Python-Prozess beendet: ${this.stderr}`));
    return new Promise((resolve, reject) => {
      this.pending.push((line) => {
        try {
          resolve(JSON.parse(line) as T);
        } catch (e) {
          reject(e);
        }
      });
      this.proc.stdin.write(JSON.stringify(msg) + '\n');
    });
  }

  async close(): Promise<void> {
    if (this.closed) return;
    this.proc.stdin.write(JSON.stringify({ cmd: 'quit' }) + '\n');
    this.proc.stdin.end();
    await new Promise<void>((resolve) => {
      if (this.closed) resolve();
      else this.proc.on('close', () => resolve());
      setTimeout(() => {
        this.proc.kill();
        resolve();
      }, 2000);
    });
  }
}
