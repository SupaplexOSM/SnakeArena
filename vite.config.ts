import { defineConfig } from 'vitest/config';

export default defineConfig({
  // Relative Pfade, damit die Seite unter https://<user>.github.io/<repo>/ funktioniert.
  base: './',
  build: {
    target: 'es2022',
  },
  // Module-Worker, damit der Python-Worker Pyodide per dynamic import laden kann.
  worker: {
    format: 'es',
  },
  test: {
    include: ['tests/**/*.test.ts'],
  },
});
