import process from 'node:process';
import { defineConfig } from '@playwright/test';

export default defineConfig({
  testDir: 'test/browser',
  workers: 1,
  timeout: 60_000,
  expect: { timeout: 30_000 },
  reporter: 'list',
  use: {
    browserName: 'chromium',
    baseURL: process.env.BROWSER_TEST_URL,
    httpCredentials: {
      username: process.env.DEMO_AUTH_USERNAME,
      password: process.env.DEMO_AUTH_PASSWORD,
    },
    trace: 'retain-on-failure',
  },
});
