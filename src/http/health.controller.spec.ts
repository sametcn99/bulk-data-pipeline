import { Test, type TestingModule } from '@nestjs/testing';
import { afterEach, beforeEach, expect, test } from 'vitest';
import { HealthController } from './health.controller.js';

let moduleRef: TestingModule;

beforeEach(async () => {
  moduleRef = await Test.createTestingModule({
    controllers: [HealthController],
  }).compile();
});

afterEach(() => moduleRef?.close());

test('covers the expected behavior', () => {
  const controller = moduleRef.get(HealthController);
  expect(controller.getHealth()).toEqual({ status: 'ok' });
});
