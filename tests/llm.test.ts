import { afterEach, expect, test, vi } from 'vitest';
import { createMessageParser, readAnswer } from '../src/llm.js';

const answer = (items: unknown[]) => ({ choices: [{ message: { content: JSON.stringify({ items }) } }] });
const tea = { title: 'чай', quantity: null, unit: null, who: 'nobody', person: null };

/** Ответы OpenRouter по очереди; последний повторяется. */
function stubFetch(...replies: [status: number, body: unknown][]) {
  const models: string[] = [];
  vi.stubGlobal('fetch', async (_url: string, init: RequestInit) => {
    models.push(JSON.parse(String(init.body)).model);
    const [status, body] = replies.length > 1 ? replies.shift()! : replies[0]!;
    return new Response(JSON.stringify(body), { status });
  });
  return models;
}
afterEach(() => vi.unstubAllGlobals());

const parser = (deadlineMs = 1000) => createMessageParser({ apiKey: 'k', models: ['a', 'b'], deadlineMs, pauseMs: 5 });
const busy = { error: { code: 429, message: 'temporarily rate-limited upstream' } };

test('модель занята — берём следующую', async () => {
  const models = stubFetch([429, busy], [200, answer([tea])]);
  expect(await parser()('…')).toMatchObject({ model: 'b', mentions: [{ title: 'Чай' }] });
  expect(models).toEqual(['a', 'b']);
});

test('ошибка внутри ответа 200 и мусор вместо JSON — тоже повод взять следующую', async () => {
  const models = stubFetch([200, busy], [200, { choices: [{ message: { content: 'Конечно! Вот:' } }] }], [200, answer([])]);
  expect((await parser()('…')).mentions).toEqual([]);
  expect(models).toEqual(['a', 'b', 'a']);
});

test('все заняты — сдаёмся к сроку', async () => {
  stubFetch([429, busy]);
  await expect(parser(60)('…')).rejects.toMatchObject({ reason: 'busy' });
});

test.each([
  [429, 'Rate limit exceeded: free-models-per-day', 'quota'],
  [401, 'User not found', 'rejected'],
])('%i %s — другие модели не помогут', async (code, message, reason) => {
  const models = stubFetch([code, { error: { code, message } }]);
  await expect(parser()('…')).rejects.toMatchObject({ reason });
  expect(models).toEqual(['a']);
});

test('негодные пункты отбрасываются, противоречивые исправляются', () => {
  const content = JSON.stringify({
    items: [
      { ...tea, title: '  газовая   горелка ', quantity: -5, unit: '' },
      { ...tea, title: '' },
      { ...tea, title: 'x'.repeat(201) },
      { ...tea, title: 'Хлеб', who: 'other' },
      { ...tea, title: 'Вода', quantity: 2.555, unit: 'л', who: 'self', person: 'Али' },
      'мусор',
    ],
  });
  expect(readAnswer('```json\n' + content + '\n```')).toEqual([
    { title: 'Газовая горелка', quantity: null, unit: null, who: 'nobody', person: null },
    { title: 'Хлеб', quantity: null, unit: null, who: 'nobody', person: null },
    { title: 'Вода', quantity: 2.56, unit: 'л', who: 'self', person: null },
  ]);
});
