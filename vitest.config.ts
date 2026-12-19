import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    // Alle Tests teilen sich eine Test-Datenbank, daher nacheinander ausführen.
    fileParallelism: false,
    testTimeout: 30_000,
    hookTimeout: 30_000,
  },
});
