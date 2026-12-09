import { defineConfig } from 'vitest/config';
import config from './vite.config.ts';

// Run from the measured revision's frontend directory, even when this harness
// is supplied from another checkout. Production aliases resolve in that root.
export default defineConfig({
  ...config,
  root: process.cwd(),
  test: {
    ...config.test,
    projects: undefined,
    environment: 'jsdom',
    include: [process.env.SHEETSPACE_PROBE ?? 'performance/*.probe.tsx'],
  },
});
