import { expect, test } from 'vitest';
import { loadConfig } from '../src/config.js';

test('принимает корректные переменные', () => {
  const env = { BOT_TOKEN: '123:abc_DEF-1', DATABASE_URL: 'postgresql://localhost/db' };
  expect(loadConfig(env)).toEqual(env);
});

test('называет проблемную переменную, но не показывает её значение', () => {
  const load = () => loadConfig({ BOT_TOKEN: 'секретное значение' });
  expect(load).toThrow(/BOT_TOKEN[\s\S]*DATABASE_URL/);
  expect(load).not.toThrow(/секретное значение/);
});
