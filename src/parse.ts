export interface ParsedItem {
  title: string;
  quantity?: number;
  unit?: string;
}

export const MAX_TITLE = 200;
const MAX_QUANTITY = 99_999_999;

/**
 * Одна строка — один пункт. Количество только после тире или двоеточия:
 * «Плов — 8 порций», «Вода: 20 л». Иначе «Палатка на 4 человека» разобралась бы неверно.
 * Непонятное («2-3 вязанки», «спальник -10») целиком остаётся в названии.
 */
export function parseItems(text: string): ParsedItem[] {
  return text
    .split('\n')
    .map((line) => line.trim().replace(/^[•*–—-]\s+/, '').replace(/\s+/g, ' '))
    .filter(Boolean)
    .map(parseLine);
}

function parseLine(line: string): ParsedItem {
  const match = /^(.+?)(?:\s[-–—]\s|:\s)(\d+(?:[.,]\d{1,2})?)(?![\d.,:/]|\s?[-–—])\s*(.*)$/.exec(line);
  if (match) {
    const [, title = '', number = '', unit = ''] = match;
    const quantity = Number(number.replace(',', '.'));
    if (quantity > 0 && quantity <= MAX_QUANTITY) {
      return { title: title.trim(), quantity, ...(unit && { unit }) };
    }
  }
  return { title: line };
}
