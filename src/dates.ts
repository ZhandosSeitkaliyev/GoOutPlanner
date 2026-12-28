// Даты выезда. Казахстан живёт по одному времени, UTC+5, без перевода часов.
const OFFSET = 5 * 60 * 60 * 1000;
export const DAY = 24 * 60 * 60 * 1000;

const MONTHS = [
  'января', 'февраля', 'марта', 'апреля', 'мая', 'июня',
  'июля', 'августа', 'сентября', 'октября', 'ноября', 'декабря',
];
const WEEKDAYS = ['вс', 'пн', 'вт', 'ср', 'чт', 'пт', 'сб'];
/** Начала слов: «субботу», «суббота» и «сб» — одно и то же. */
const WEEKDAY_WORDS: [RegExp, number][] = [
  [/^(вс|воскресень[ея])$/, 0],
  [/^(пн|понедельник)$/, 1],
  [/^(вт|вторник)$/, 2],
  [/^(ср|сред[ауы])$/, 3],
  [/^(чт|четверг)$/, 4],
  [/^(пт|пятниц[ауы])$/, 5],
  [/^(сб|суббот[ауы])$/, 6],
];
const RELATIVE: Record<string, number> = { сегодня: 0, завтра: 1, послезавтра: 2 };
const FILLERS = new Set(['в', 'во', 'к', 'на', 'г', 'г.', 'года', 'час', 'часа', 'часов', 'ч', 'ч.', 'выезд', 'выезжаем']);
const MAX_DAYS_AHEAD = 730;

export interface When {
  startsAt: Date;
  hasTime: boolean;
}

/** Номер дня по местному календарю: разница номеров — это разница дат, а не часов. */
const dayNumber = (date: Date) => Math.floor((date.getTime() + OFFSET) / DAY);
const local = (date: Date) => new Date(date.getTime() + OFFSET);

export function daysUntil(startsAt: Date, now: Date): number {
  return dayNumber(startsAt) - dayNumber(now);
}

/** Момент по местному времени в тот же день, что и date, со сдвигом на days. */
export function localTime(date: Date, days: number, hours: number): Date {
  return new Date((dayNumber(date) + days) * DAY - OFFSET + hours * 60 * 60 * 1000);
}

/** past — дата уже прошла, null — не разобрали. Непонятный остаток не игнорируем, а переспрашиваем. */
export function parseWhen(text: string, now: Date): When | 'past' | null {
  const line = ` ${text.toLowerCase().replaceAll('ё', 'е').replace(/[,\s]+/g, ' ').trim()} `;
  const found = findDate(line, now);
  if (!found) return null;

  const time = findTime(found.rest);
  if (time === 'invalid') return null;
  const weekday = local(new Date(found.day * DAY - OFFSET)).getUTCDay();
  for (const word of (time?.rest ?? found.rest).split(' ').filter(Boolean)) {
    if (FILLERS.has(word)) continue;
    // «в субботу 16 января»: день недели должен совпасть с датой, иначе в сообщении ошибка.
    if (WEEKDAY_WORDS.some(([pattern, day]) => pattern.test(word) && day === weekday)) continue;
    return null;
  }

  const startsAt = new Date(found.day * DAY - OFFSET + (time ? time.minutes * 60 * 1000 : 0));
  const ahead = daysUntil(startsAt, now);
  if (ahead < 0 || (time && startsAt <= now)) return 'past';
  if (ahead > MAX_DAYS_AHEAD) return null;
  return { startsAt, hasTime: time !== null };
}

function findDate(line: string, now: Date): { day: number; rest: string } | null {
  const without = (match: RegExpMatchArray) =>
    `${line.slice(0, match.index)} ${line.slice(match.index! + match[0].length)}`;

  for (const match of line.matchAll(/(?<=\s)(\d{1,2})[./](\d{1,2})(?:[./](\d{4}|\d{2}))?(?=\s)/g)) {
    const day = calendarDay(Number(match[1]), Number(match[2]), match[3], now);
    if (day !== null) return { day, rest: without(match) };
  }
  const names = MONTHS.map((month) => month.slice(0, 3).replace('мая', 'ма[йя]')).join('|');
  const named = new RegExp(`(?<=\\s)(\\d{1,2}) (${names})[а-я]*\\.?(?: (\\d{4}))?(?=\\s)`).exec(line);
  if (named) {
    const month = MONTHS.findIndex((name) => name.slice(0, 3) === named[2]!.replace('май', 'мая')) + 1;
    const day = calendarDay(Number(named[1]), month, named[3], now);
    return day === null ? null : { day, rest: without(named) };
  }

  const today = dayNumber(now);
  for (const match of line.matchAll(/(?<=\s)[а-я]+(?=\s)/g)) {
    const shift = RELATIVE[match[0]];
    if (shift !== undefined) return { day: today + shift, rest: without(match) };
    const weekday = WEEKDAY_WORDS.find(([pattern]) => pattern.test(match[0]))?.[1];
    // «В субботу», сказанное в субботу, — это следующая суббота.
    if (weekday !== undefined) {
      const ahead = (weekday - local(now).getUTCDay() + 7) % 7 || 7;
      return { day: today + ahead, rest: without(match) };
    }
  }
  return null;
}

/** Без года берём ближайшую такую дату. Несуществующие (31.02) — null. */
function calendarDay(day: number, month: number, year: string | undefined, now: Date): number | null {
  const today = dayNumber(now);
  const at = (y: number): number | null => {
    const date = new Date(Date.UTC(y, month - 1, day));
    return date.getUTCMonth() === month - 1 && date.getUTCDate() === day ? date.getTime() / DAY : null;
  };
  if (year) return at(Number(year.length === 2 ? `20${year}` : year));
  const thisYear = at(local(now).getUTCFullYear());
  return thisYear !== null && thisYear >= today ? thisYear : at(local(now).getUTCFullYear() + 1);
}

function findTime(line: string): { minutes: number; rest: string } | 'invalid' | null {
  const clock = /(?<=\s)(\d{1,2})[:.](\d{2})(?=\s)/.exec(line);
  const spoken =
    /(?<=\s)(?:(?:в|к) )?(\d{1,2})(?: (?:часов|часа|час|ч\.?))? (утра|дня|вечера|ночи)(?=\s)/.exec(line) ??
    /(?<=\s)(?:в|к) (\d{1,2})(?=\s)/.exec(line);
  const match = clock ?? spoken;
  if (!match) return null;

  let hours = Number(match[1]);
  const minutes = clock ? Number(match[2]) : 0;
  if (!clock && match[2]) {
    if (hours < 1 || hours > 12) return 'invalid';
    if (match[2] === 'вечера' && hours < 12) hours += 12;
    if (match[2] === 'дня' && hours < 7) hours += 12;
    if (match[2] === 'ночи' && hours === 12) hours = 0;
  }
  if (hours > 23 || minutes > 59) return 'invalid';
  const rest = `${line.slice(0, match.index)} ${line.slice(match.index + match[0].length)}`;
  return { minutes: hours * 60 + minutes, rest };
}

/** «сб, 16 января, 18:00». Год показываем, если дата далеко: так видна ошибка в «ближайшей дате». */
export function formatWhen({ startsAt, hasTime }: When, now: Date): string {
  const date = local(startsAt);
  const year = daysUntil(startsAt, now) > 180 ? ` ${date.getUTCFullYear()} года` : '';
  const time = hasTime ? `, ${date.toISOString().slice(11, 16)}` : '';
  return `${WEEKDAYS[date.getUTCDay()]}, ${date.getUTCDate()} ${MONTHS[date.getUTCMonth()]}${year}${time}`;
}
