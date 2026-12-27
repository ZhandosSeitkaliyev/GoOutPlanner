import { InlineKeyboard } from 'grammy';
import type { Event, ItemStatus } from './generated/prisma/client.js';
import { assigneeNames, type ItemView } from './planner.js';

// Ограничения Telegram: 4096 символов в сообщении и 100 кнопок под ним.
const MAX_TEXT = 4000;
const MAX_BUTTONS = 90;
const MAX_BUTTON_TEXT = 40;

const STATUS: Record<ItemStatus, { icon: string; label: string }> = {
  needed: { icon: '⬜', label: 'Нужно' },
  bought: { icon: '🛒', label: 'Куплено' },
  packed: { icon: '🎒', label: 'Упаковано' },
  ready: { icon: '✅', label: 'Готово' },
};

export interface View {
  text: string;
  keyboard: InlineKeyboard;
}

export function itemCard(item: ItemView): View {
  const { icon, label } = STATUS[item.status];
  const taken = item.assignments.length > 0;
  const text = [
    itemTitle(item),
    taken ? `Берёт: ${assigneeNames(item)}` : '⚠️ Пока никто не взял',
    `${icon} ${label}`,
  ].join('\n');

  const keyboard = new InlineKeyboard();
  if (taken) {
    for (const status of ['needed', 'bought', 'packed', 'ready'] as const) {
      const mark = status === item.status ? '• ' : '';
      keyboard.text(mark + STATUS[status].label, `c:${status}:${item.id}`);
      if (status === 'bought') keyboard.row();
    }
    keyboard.row().text('Тоже беру', `c:also:${item.id}`).text('Не смогу взять', `c:drop:${item.id}`);
  } else {
    keyboard.text('✋ Беру', `c:take:${item.id}`);
  }
  keyboard.row().text('Убрать из списка', `c:ask:${item.id}`);
  return { text, keyboard };
}

export function removalQuestion(item: ItemView): View {
  return {
    text: `Убрать из списка: ${itemTitle(item)}?`,
    keyboard: new InlineKeyboard()
      .text('Да, убрать', `c:remove:${item.id}`)
      .text('Нет', `c:show:${item.id}`),
  };
}

export function eventList(event: Event, items: ItemView[]): View {
  const free = items.filter((item) => item.assignments.length === 0);
  const taken = items.filter((item) => item.assignments.length > 0);
  const ready = items.filter((item) => item.status === 'ready').length;

  const lines = [`🗓 ${event.title}`];
  if (items.length === 0) lines.push('', 'Список пуст. Добавь первое: /add Плов — 8 порций');
  else lines.push(`Готово ${ready} из ${items.length}`);
  if (free.length > 0) lines.push('', '⚠️ Никто не взял:', ...free.map((item) => `• ${itemTitle(item)}`));
  if (taken.length > 0) {
    lines.push('', 'Уже берут:');
    lines.push(...taken.map((i) => `${STATUS[i.status].icon} ${itemTitle(i)} — ${assigneeNames(i)}`));
  }
  if (taken.length > 0) lines.push('', '⬜ нужно  🛒 куплено  🎒 упаковано  ✅ готово');

  const keyboard = new InlineKeyboard();
  [...free, ...taken].slice(0, MAX_BUTTONS).forEach((item, index) => {
    if (index > 0 && index % 2 === 0) keyboard.row();
    const isFree = item.assignments.length === 0;
    const label = cut(`${isFree ? '✋ Беру:' : STATUS[item.status].icon} ${item.title}`, MAX_BUTTON_TEXT);
    keyboard.text(label, `l:${isFree ? 'take' : 'open'}:${item.id}`);
  });
  return { text: fitLines(lines), keyboard };
}

export function finishQuestion(event: Event): View {
  return {
    text: `Завершить «${event.title}»? Список уйдёт в историю, менять его будет нельзя.`,
    keyboard: new InlineKeyboard()
      .text('Да, завершить', `f:yes:${event.id}`)
      .text('Нет', `f:no:${event.id}`),
  };
}

function itemTitle(item: ItemView): string {
  if (!item.quantity) return item.title;
  const quantity = item.quantity.toString().replace('.', ',');
  return `${item.title} — ${[quantity, item.unit].filter(Boolean).join(' ')}`;
}

function cut(text: string, max: number): string {
  const chars = [...text];
  return chars.length <= max ? text : `${chars.slice(0, max - 1).join('')}…`;
}

function fitLines(lines: string[]): string {
  let text = '';
  for (const [index, line] of lines.entries()) {
    if (text.length + line.length > MAX_TEXT) return `${text}\n…и ещё строк: ${lines.length - index}`;
    text += (index > 0 ? '\n' : '') + line;
  }
  return text;
}
