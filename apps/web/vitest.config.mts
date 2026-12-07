import { availableParallelism } from 'node:os';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vitest/config';

// Every worker boots its own jsdom and a React tree. With one worker per logical core (the default
// is cores - 1) the machine is oversubscribed as soon as anything else runs next to it (turbo runs
// the other packages' suites at the same time): jsdom start-up measured 7.7 s per file instead of
// 1.7 s, and fast tests stalled past the 5 s timeout. Half the cores gave the same wall time for
// the whole suite (233 s vs 253 s) with environment time halved.
const WORKERS = Math.max(2, Math.floor(availableParallelism() / 2));

export default defineConfig({
  plugins: [react()],
  test: {
    environment: 'jsdom',
    include: ['src/**/*.test.{ts,tsx}'],
    setupFiles: ['./vitest.setup.ts'],
    maxWorkers: WORKERS,
    // next-intl's ESM build imports 'next/server' without an extension; inlining lets Vite resolve it.
    server: { deps: { inline: ['next-intl'] } },
  },
});
