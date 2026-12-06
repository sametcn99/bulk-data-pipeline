import assert from 'node:assert/strict';
import { test } from 'vitest';
import { readApiConfig } from './env.js';

const env = {
  DEMO_AUTH_USERNAME: 'sample',
  DEMO_AUTH_PASSWORD: 'sample:password',
  API_PORT: '4000',
  DEMO_ALLOWED_ORIGINS: 'https://demo.example.test, http://127.0.0.1:5174/',
};

test('reports missing and invalid settings using variable names only', () => {
  assert.throws(
    () => readApiConfig({}),
    /DEMO_AUTH_USERNAME.*DEMO_AUTH_PASSWORD/,
  );
  assert.throws(
    () =>
      readApiConfig({
        ...env,
        DEMO_AUTH_USERNAME: 'invalid:user',
        DEMO_AUTH_PASSWORD: 'invalid\npassword',
        PORT: '1e3',
        API_PORT: '65536',
        DEMO_ALLOWED_ORIGINS: 'https://demo.example.test/secret-path',
      }),
    (error) => {
      assert.ok(error instanceof Error);
      assert.equal(
        error.message,
        'Invalid API environment settings. Check these values: PORT, API_PORT, DEMO_AUTH_USERNAME, DEMO_AUTH_PASSWORD, DEMO_ALLOWED_ORIGINS.',
      );
      return true;
    },
  );
});

test('retains defaults and local port settings', () => {
  const credentials = {
    DEMO_AUTH_USERNAME: env.DEMO_AUTH_USERNAME,
    DEMO_AUTH_PASSWORD: env.DEMO_AUTH_PASSWORD,
  };
  const defaults = readApiConfig(credentials);
  assert.equal(defaults.host, '127.0.0.1');
  assert.equal(defaults.port, 3000);

  const config = readApiConfig({
    ...credentials,
    HOST: ' 0.0.0.0 ',
    PORT: ' 4200 ',
  });
  assert.equal(config.host, '0.0.0.0');
  assert.equal(config.port, 4200);
  assert.ok(config.demoAuth.allowedOrigins.has('http://localhost:4200'));
  assert.equal(config.demoAuth.password, env.DEMO_AUTH_PASSWORD);
});
