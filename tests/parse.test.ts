import { expect, test } from 'vitest';
import { parseItems } from '../src/parse.js';

test.each([
  ['Плов — 8 порций', { title: 'Плов', quantity: 8, unit: 'порций' }],
  ['Плов - 8', { title: 'Плов', quantity: 8 }],
  ['Вода: 20 л', { title: 'Вода', quantity: 20, unit: 'л' }],
  ['Мясо — 2,5 кг', { title: 'Мясо', quantity: 2.5, unit: 'кг' }],
  ['Телескоп', { title: 'Телескоп' }],
  ['Палатка на 4 человека', { title: 'Палатка на 4 человека' }],
  ['Спальник -10', { title: 'Спальник -10' }],
  ['Дрова — 2-3 вязанки', { title: 'Дрова — 2-3 вязанки' }],
  ['Сбор в 18:30', { title: 'Сбор в 18:30' }],
  ['Соль — 0', { title: 'Соль — 0' }],
  ['Песок — 999999999999 кг', { title: 'Песок — 999999999999 кг' }],
])('%s', (line, expected) => {
  expect(parseItems(line)).toEqual([expected]);
});

test('каждая строка — отдельный пункт, маркеры и пустые строки отбрасываются', () => {
  expect(parseItems('- Термос\n\n• Плед  тёплый\n').map((i) => i.title)).toEqual(['Термос', 'Плед тёплый']);
});
