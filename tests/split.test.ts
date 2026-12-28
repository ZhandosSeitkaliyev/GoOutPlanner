import { expect, test } from 'vitest';
import { minTransfers, parseExpense, splitEvenly, type Transfer } from '../src/split.js';

const total = (values: Iterable<number>) => [...values].reduce((a, b) => a + b, 0);

function apply(balances: Map<string, number>, transfers: Transfer[]) {
  const left = new Map(balances);
  for (const { from, to, amount } of transfers) {
    expect(amount).toBeGreaterThan(0);
    left.set(from, left.get(from)! + amount);
    left.set(to, left.get(to)! - amount);
  }
  return [...left.values()].filter((balance) => balance !== 0);
}

/** Независимая проверка минимума: полный перебор переводов. */
function bruteMinimum(values: number[]): number {
  const open = values.filter((v) => v !== 0);
  if (open.length === 0) return 0;
  const [first, ...rest] = open as [number, ...number[]];
  let best = Infinity;
  rest.forEach((other, i) => {
    if (first * other < 0) best = Math.min(best, 1 + bruteMinimum(rest.with(i, other + first)));
  });
  return best;
}

test('деление без потерь: 10 000 на троих', () => {
  expect([...splitEvenly(10_000, ['a', 'b', 'c']).values()]).toEqual([3334, 3333, 3333]);
});

test('пример из концепции: пятеро, 25 000', () => {
  const balances = new Map([['Данияр', 3000], ['Али', 7000], ['Руслан', 0], ['Арман', -5000], ['Тимур', -5000]]);
  const transfers = minTransfers(balances);
  expect(apply(balances, transfers)).toEqual([]);
  expect(transfers).toHaveLength(3);
});

test('две независимые пары не смешиваются, где жадный способ дал бы лишний перевод', () => {
  const balances = new Map([['a', 6], ['b', 5], ['c', 4], ['d', -9], ['e', -6]]);
  expect(minTransfers(balances)).toHaveLength(3);
});

test('случайные расчёты: всё сходится и переводов минимум', () => {
  let seed = 7;
  const random = (n: number) => (seed = (seed * 48271) % 2147483647) % n;
  for (let round = 0; round < 400; round++) {
    const values = Array.from({ length: 2 + random(5) }, () => random(13) - 6);
    values.push(-total(values));
    const balances = new Map(values.map((v, i) => [String(i), v]));
    const transfers = minTransfers(balances);
    expect(apply(balances, transfers)).toEqual([]);
    expect(transfers.length).toBe(bruteMinimum(values));
  }
});

test.each([15, 40])('большая компания (%i человек) считается быстро и сходится', (count) => {
  const values = Array.from({ length: count - 1 }, (_, i) => (i % 2 ? 1 : -1) * (1000 + i * i * 37));
  values.push(-total(values));
  const balances = new Map(values.map((v, i) => [String(i), v]));
  const started = performance.now();
  const transfers = minTransfers(balances);
  expect(performance.now() - started).toBeLessThan(500);
  expect(apply(balances, transfers)).toEqual([]);
  expect(transfers.length).toBeLessThan(count);
});

test.each([
  ['12000 бензин', 12000, 'бензин'],
  ['бензин 12000', 12000, 'бензин'],
  ['12 000 бензин', 12000, 'бензин'],
  ['Бензин туда-обратно — 12 000 ₸', 12000, 'Бензин туда-обратно'],
  ['12к бензин', 12000, 'бензин'],
  ['продукты 7,5 тыс', 7500, 'продукты'],
  ['3000₸ уголь 2 мешка', 3000, 'уголь 2 мешка'],
  ['2 мешка угля 3000 тг', 3000, '2 мешка угля'],
  ['5000', 5000, ''],
  ['5000 кофе', 5000, 'кофе'],
  // Тире без пробела, а не отрицательная сумма.
  ['бензин -500', 500, 'бензин'],
])('трата «%s»', (text, amount, title) => {
  expect(parseExpense(text)).toEqual({ amount, title });
});

test.each([
  ['2 мешка угля 3000', 'ambiguous'],
  ['бензин', null],
  ['', null],
  ['0 бензин', null],
  ['1500.50 бензин', null],
  ['999999999999 бензин', null],
])('непонятная сумма «%s»', (text, expected) => {
  expect(parseExpense(text)).toEqual(expected);
});
