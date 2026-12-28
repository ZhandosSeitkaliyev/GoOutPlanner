// Чистая арифметика расходов: целые тенге, без базы и Telegram.

export interface Transfer {
  from: string;
  to: string;
  amount: number;
}

/** Делит сумму поровну без потерь: лишние тенге достаются первым в списке. */
export function splitEvenly(amount: number, people: string[]): Map<string, number> {
  const base = Math.floor(amount / people.length);
  const extra = amount % people.length;
  return new Map(people.map((id, index) => [id, base + (index < extra ? 1 : 0)]));
}

/** До стольких человек ищем точный минимум; дальше перебор слишком долгий. */
const EXACT_LIMIT = 15;

/**
 * Кто кому переводит, чтобы все балансы стали нулевыми (плюс — должны ему, минус — должен он).
 * Если люди распадаются на группы с нулевой суммой, внутри группы из k человек хватает k−1 перевода.
 * Поэтому минимум переводов — это максимум таких групп.
 */
export function minTransfers(balances: Map<string, number>): Transfer[] {
  const people = [...balances].filter(([, balance]) => balance !== 0);
  if (people.length > EXACT_LIMIT) return settle(people);
  return zeroSumGroups(people).flatMap(settle);
}

function zeroSumGroups(people: [string, number][]): [string, number][][] {
  const size = 1 << people.length;
  const sum = new Array<number>(size).fill(0);
  const groups = new Array<number>(size).fill(0);
  const last = new Array<number>(size).fill(-1);

  for (let mask = 1; mask < size; mask++) {
    const low = 31 - Math.clz32(mask & -mask);
    sum[mask] = sum[mask & (mask - 1)]! + people[low]![1];
    let best = -1;
    for (let i = 0; i < people.length; i++) {
      if (!(mask & (1 << i))) continue;
      const count = groups[mask ^ (1 << i)]!;
      if (count > best) {
        best = count;
        last[mask] = i;
      }
    }
    groups[mask] = best + (sum[mask] === 0 ? 1 : 0);
  }

  // Идём назад по лучшему пути: каждый раз, когда сумма оставшихся ноль, группа закончилась.
  const result: [string, number][][] = [];
  let group: [string, number][] = [];
  for (let mask = size - 1; mask > 0; ) {
    const i = last[mask]!;
    group.push(people[i]!);
    mask ^= 1 << i;
    if (sum[mask] === 0) {
      result.push(group);
      group = [];
    }
  }
  return result;
}

/** Самый большой должник платит самому большому кредитору, пока все не рассчитаются. */
function settle(people: [string, number][]): Transfer[] {
  const left = people.map(([id, balance]) => ({ id, balance }));
  const transfers: Transfer[] = [];
  for (;;) {
    const debtor = left.reduce((a, b) => (b.balance < a.balance ? b : a), left[0]!);
    const creditor = left.reduce((a, b) => (b.balance > a.balance ? b : a), left[0]!);
    const amount = Math.min(-debtor.balance, creditor.balance);
    if (amount <= 0) return transfers;
    debtor.balance += amount;
    creditor.balance -= amount;
    transfers.push({ from: debtor.id, to: creditor.id, amount });
  }
}

export interface ParsedExpense {
  amount: number;
  title: string;
}

const MAX_AMOUNT = 100_000_000;
const NUMBER = String.raw`(\d{1,3}(?:[ \u00a0\u202f]\d{3})+|\d+(?:[.,]\d+)?)`;
const SUFFIX = String.raw`(?:\s?(к|k|тыс\.?))?(?:\s?(₸|тг\.?|тенге))?`;
const EDGE = String.raw`[\s—–:,-]`;
const AT_START = new RegExp(`^${NUMBER}${SUFFIX}(?=${EDGE}|$)`, 'iu');
const AT_END = new RegExp(`(?:^|${EDGE})${NUMBER}${SUFFIX}$`, 'iu');

/**
 * «12000 бензин», «бензин 12 000 ₸», «12к бензин».
 * ambiguous — числа с обеих сторон («2 мешка угля 3000»): гадать с деньгами нельзя.
 */
export function parseExpense(text: string): ParsedExpense | 'ambiguous' | null {
  const line = text.trim().replace(/[^\S\u00a0\u202f]+/g, ' ');
  const start = AT_START.exec(line);
  const end = AT_END.exec(line);
  const same = start && end && start[0].length === line.length;

  let match = start ?? end;
  if (start && end && !same) {
    // Знак тенге однозначно указывает, где сумма.
    if (Boolean(start[3]) === Boolean(end[3])) return 'ambiguous';
    match = start[3] ? start : end;
  }
  if (!match) return null;

  const digits = match[1]!.replace(/[ \u00a0\u202f]/g, '').replace(',', '.');
  const amount = Math.round(Number(digits) * (match[2] ? 1000 : 1) * 100) / 100;
  if (!Number.isInteger(amount) || amount < 1 || amount > MAX_AMOUNT) return null;

  const rest = match === start ? line.slice(match[0].length) : line.slice(0, match.index);
  const title = rest.replace(/^[\s—–:,-]+|[\s—–:,-]+$/g, '');
  return { amount, title };
}
