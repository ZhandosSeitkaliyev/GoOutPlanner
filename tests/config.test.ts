import { expect, test } from 'vitest';
import { loadConfig } from '../src/config.js';

test('принимает корректные переменные', () => {
  const env = { BOT_TOKEN: '123:abc_DEF-1', DATABASE_URL: 'postgresql://localhost/db' };
  expect(loadConfig(env)).toMatchObject(env);
});

test('модели AI: свой список через запятую, иначе список по умолчанию', () => {
  const env = { BOT_TOKEN: '123:abc', DATABASE_URL: 'postgresql://localhost/db' };
  expect(loadConfig({ ...env, OPENROUTER_MODELS: 'a/b, c/d:free' }).OPENROUTER_MODELS).toEqual(['a/b', 'c/d:free']);
  expect(loadConfig({ ...env, OPENROUTER_MODELS: '' }).OPENROUTER_MODELS.length).toBeGreaterThan(1);
});

test('называет проблемную переменную, но не показывает её значение', () => {
  const load = () => loadConfig({ BOT_TOKEN: 'секретное значение' });
  expect(load).toThrow(/BOT_TOKEN[\s\S]*DATABASE_URL/);
  expect(load).not.toThrow(/секретное значение/);
});
