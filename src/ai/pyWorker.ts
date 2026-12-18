/// <reference lib="webworker" />
/**
 * Web Worker mit einer eigenen Pyodide-Instanz. Führt python/runner.py aus und damit die KIs.
 * Kommunikation: { id, type, ...args } -> { id, ok, result | error }.
 */
import runnerSource from '../../python/runner.py?raw';
import snakeArenaSource from '../../python/snake_arena.py?raw';

interface PyodideLike {
  FS: { writeFile(path: string, data: string): void };
  runPython(code: string): unknown;
  pyimport(name: string): Record<string, (...args: unknown[]) => string>;
}

type Request =
  | { id: number; type: 'init'; indexURL: string }
  | { id: number; type: 'load'; handle: number; source: string; name: string }
  | { id: number; type: 'start'; handle: number; me: number; info: string }
  | { id: number; type: 'tick'; state: string; handles: number[]; budgetMs?: number }
  | { id: number; type: 'end'; handle: number; result: string }
  | { id: number; type: 'unload'; handle: number };

let runner: Record<string, (...args: unknown[]) => string> | null = null;

async function init(indexURL: string): Promise<string> {
  const mod = (await import(/* @vite-ignore */ `${indexURL}pyodide.mjs`)) as {
    loadPyodide(opts: { indexURL: string }): Promise<PyodideLike>;
  };
  const py = await mod.loadPyodide({ indexURL });
  py.FS.writeFile('/home/pyodide/snake_arena.py', snakeArenaSource);
  py.FS.writeFile('/home/pyodide/runner.py', runnerSource);
  py.runPython('import sys\nif "/home/pyodide" not in sys.path: sys.path.insert(0, "/home/pyodide")');
  runner = py.pyimport('runner');
  return String(py.runPython('import sys; sys.version.split()[0]'));
}

function call(name: string, ...args: unknown[]): unknown {
  if (!runner) throw new Error('Pyodide ist noch nicht geladen');
  return JSON.parse(runner[name]!(...args));
}

self.onmessage = async (e: MessageEvent<Request>) => {
  const msg = e.data;
  try {
    let result: unknown;
    switch (msg.type) {
      case 'init':
        result = { python: await init(msg.indexURL) };
        break;
      case 'load':
        result = call('js_load', msg.handle, msg.source, msg.name);
        break;
      case 'start':
        result = call('js_start', msg.handle, msg.me, msg.info);
        break;
      case 'tick':
        result = call('js_tick', msg.state, JSON.stringify(msg.handles), msg.budgetMs ?? null);
        break;
      case 'end':
        result = call('js_end', msg.handle, msg.result);
        break;
      case 'unload':
        result = call('js_unload', msg.handle);
        break;
    }
    self.postMessage({ id: msg.id, ok: true, result });
  } catch (err) {
    self.postMessage({ id: msg.id, ok: false, error: err instanceof Error ? err.message : String(err) });
  }
};
