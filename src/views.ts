import { InlineKeyboard } from 'grammy';
import { formatWhen } from './dates.js';
import type { Event, ItemStatus } from './generated/prisma/client.js';
import { assigneeNames, confirmed, type ItemView, personName, proposed, proposedNames } from './planner.js';
import type { Suggestion } from './suggestions.js';
import type { View } from './telegram.js';

// Ограничения Telegram: 4096 символов в сообщении и 100 кнопок под ним.
const MAX_TEXT = 4000;
export const MAX_BUTTONS = 90;
export const MAX_BUTTON_TEXT = 40;

export const STATUS: Record<ItemStatus, { icon: string; label: string }> = {
  needed: { icon: '⬜', label: 'Нужно' },
  bought: { icon: '🛒', label: 'Куплено' },
  packed: { icon: '🎒', label: 'Упаковано' },
  ready: { icon: '✅', label: 'Готово' },
};

export function itemCard(item: ItemView): View {
  const { icon, label } = STATUS[item.status];
  const taken = confirmed(item).length > 0;
  const waiting = !taken && proposed(item).length > 0;
  const text = [
    itemTitle(item),
    taken ? `Берёт: ${assigneeNames(item)}` : '⚠️ Пока никто не взял',
    ...(waiting ? [`❓ Ждём ответа: ${proposedNames(item)}`] : []),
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
    if (waiting) keyboard.text('Не смогу взять', `c:drop:${item.id}`);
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
  const free = items.filter((item) => confirmed(item).length === 0);
  const taken = items.filter((item) => confirmed(item).length > 0);
  const ready = items.filter((item) => item.status === 'ready').length;

  const finished = event.status === 'archived';
  const lines = [finished ? `🏁 ${event.title} — выезд завершён` : `🗓 ${event.title}${eventDate(event)}`];
  if (items.length === 0) lines.push('', 'Список пуст. Добавь первое: /add Плов — 8 порций');
  else lines.push(`Готово ${ready} из ${items.length}`);
  if (free.length > 0) lines.push('', '⚠️ Никто не взял:', ...free.map(freeLine));
  if (taken.length > 0) {
    lines.push('', 'Уже берут:');
    lines.push(...taken.map((i) => `${STATUS[i.status].icon} ${itemTitle(i)} — ${assigneeNames(i)}`));
  }
  if (taken.length > 0) lines.push('', '⬜ нужно  🛒 куплено  🎒 упаковано  ✅ готово');

  const keyboard = new InlineKeyboard();
  if (finished) return { text: fitLines(lines), keyboard };
  [...free, ...taken].slice(0, MAX_BUTTONS).forEach((item, index) => {
    if (index > 0 && index % 2 === 0) keyboard.row();
    const isFree = confirmed(item).length === 0;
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

function eventDate({ startsAt, hasStartTime }: Event): string {
  return startsAt ? ` — ${formatWhen({ startsAt, hasTime: hasStartTime }, new Date())}` : '';
}

function freeLine(item: ItemView): string {
  const waiting = proposedNames(item);
  return `• ${itemTitle(item)}${waiting && ` — ❓ ждём ответа: ${waiting}`}`;
}

/** Предложения AI из одного сообщения: до решения, после решения и кнопка «Беру». */
export function suggestionList(suggestions: Suggestion[], known: string[] = []): View {
  const pending = suggestions.filter((s) => s.state === 'shown');
  const lines = [pending.length > 0 ? '🤖 Предлагаю добавить в список:' : '🤖 Разобрали:', ''];
  lines.push(...suggestions.map(suggestionLine));
  if (known.length > 0) lines.push('', `Уже в списке: ${known.join(', ')}`);
  if (pending.length > 0) lines.push('', 'Добавлю только то, что подтвердите кнопкой.');

  const keyboard = new InlineKeyboard();
  for (const s of suggestions) {
    if (s.state === 'shown') {
      keyboard.text(cut(`✅ ${s.title}`, MAX_BUTTON_TEXT), `s:add:${s.id}`).text('✖️', `s:no:${s.id}`).row();
    } else if (s.state === 'applied' && s.item && confirmed(s.item).length === 0) {
      keyboard.text(cut(`✋ Беру: ${s.title}`, MAX_BUTTON_TEXT), `s:take:${s.id}`).row();
    }
  }
  const batchId = suggestions[0]?.batchId;
  if (pending.length > 1) {
    keyboard.text('Добавить всё', `s:all:${batchId}`).text('Ничего не надо', `s:none:${batchId}`);
  }
  return { text: fitLines(lines), keyboard };
}

function suggestionLine(s: Suggestion): string {
  if (s.state === 'dismissed') return `✖️ ${s.title}`;
  if (s.state === 'applied') {
    if (!s.item) return `✖️ ${s.title} — убрано из списка`;
    if (confirmed(s.item).length > 0) return `✅ ${itemTitle(s.item)} — берёт ${assigneeNames(s.item)}`;
    const waiting = proposedNames(s.item);
    return `✅ ${itemTitle(s.item)} — ${waiting ? `❓ ждём ответа: ${waiting}` : '⚠️ никто не взял'}`;
  }
  const person = s.assignee ? personName(s.assignee) : s.candidateName;
  const title = s.item ? `${itemTitle(s.item)} (уже в списке)` : itemTitle(s);
  return `• ${title}${person ? ` — берёт ${person}?` : ''}`;
}

export function itemTitle(item: Pick<ItemView, 'title' | 'quantity' | 'unit'>): string {
  if (!item.quantity) return item.title;
  const quantity = item.quantity.toString().replace('.', ',');
  return `${item.title} — ${[quantity, item.unit].filter(Boolean).join(' ')}`;
}

export function cut(text: string, max: number): string {
  const chars = [...text];
  return chars.length <= max ? text : `${chars.slice(0, max - 1).join('')}…`;
}

export function fitLines(lines: string[]): string {
  let text = '';
  for (const [index, line] of lines.entries()) {
    if (text.length + line.length > MAX_TEXT) return `${text}\n…и ещё строк: ${lines.length - index}`;
    text += (index > 0 ? '\n' : '') + line;
  }
  return text;
}
