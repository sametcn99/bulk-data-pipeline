import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    projects: [
      {
        test: {
          name: 'unit',
          include: ['src/**/*.spec.ts', 'web/src/**/*.spec.ts'],
        },
      },
      { test: { name: 'e2e', include: ['test/**/*.e2e-spec.mjs'] } },
      {
        test: {
          name: 'integration',
          include: ['test/integration/**/*.test.mjs'],
        },
      },
    ],
  },
});
