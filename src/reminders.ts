import { type Api, GrammyError, InlineKeyboard } from 'grammy';
import type { MessageEntity } from 'grammy/types';
import { DAY, daysUntil, formatWhen, localTime, type When } from './dates.js';
import type { Db } from './db.js';
import type { Event, User } from './generated/prisma/client.js';
import { type Actor, audit, confirmed, getEventItems, type ItemView, personName, proposed, requireEvent } from './planner.js';
import { cut, itemTitle, STATUS } from './views.js';

/** За сколько дней напоминаем: ещё можно купить, пора паковать, последняя проверка. */
export const REMIND_DAYS = [3, 1, 0] as const;
type DaysBefore = (typeof REMIND_DAYS)[number];

// Расписание — в vercel.json: 05:00 UTC, то есть 10:00 в Казахстане. На Hobby запуск может
// прийти в любую минуту этого часа.
const RUN_HOUR = 10;
const RUN_WINDOW_HOURS = 1;

/** Напоминания, которые ещё успеют прийти. */
export function upcomingReminders({ startsAt, hasTime }: When, now: Date): DaysBefore[] {
  return REMIND_DAYS.filter((days) => {
    if (localTime(startsAt, -days, RUN_HOUR) <= now) return false;
    const latest = localTime(startsAt, -days, RUN_HOUR + RUN_WINDOW_HOURS);
    return days > 0 || !hasTime || startsAt >= latest;
  });
}

export async function setWhen(db: Db, actor: Actor, { startsAt, hasTime }: When) {
  const { id } = await requireEvent(db, actor.chatId);
  return db.$transaction(async (tx) => {
    const event = await tx.event.update({
      where: { id },
      data: { startsAt, hasStartTime: hasTime, remindersMuted: false },
    });
    // Дату перенесли — напоминания нужны заново.
    await tx.eventReminder.deleteMany({ where: { eventId: id } });
    await audit(tx, id, actor, 'event', id, 'scheduled', undefined, { startsAt: startsAt.toISOString(), hasTime });
    return event;
  });
}

export async function muteReminders(db: Db, actor: Actor, eventId: string, muted: boolean): Promise<string> {
  const { count } = await db.event.updateMany({
    where: { id: eventId, telegramChatId: actor.chatId, status: 'active' },
    data: { remindersMuted: muted },
  });
  if (count === 0) return 'Этот выезд уже завершён';
  await audit(db, eventId, actor, 'event', eventId, muted ? 'reminders_muted' : 'reminders_unmuted');
  return muted ? 'Больше не напоминаю об этом выезде' : 'Снова буду напоминать';
}

/** Вызывается раз в день. Сбой в одном чате не мешает остальным. */
export async function sendReminders(db: Db, api: Api, now: Date) {
  const result = { sent: 0, nothingToSay: 0, failed: 0 };
  const events = await db.event.findMany({
    where: {
      status: 'active',
      remindersMuted: false,
      startsAt: { gte: localTime(now, 0, 0), lt: new Date(localTime(now, 0, 0).getTime() + 4 * DAY) },
    },
  });

  for (const event of events) {
    const startsAt = event.startsAt!;
    const daysBefore = REMIND_DAYS.find((days) => days === daysUntil(startsAt, now));
    if (daysBefore === undefined || (event.hasStartTime && startsAt <= now)) continue;

    // Сначала занимаем, потом шлём: Vercel может запустить расписание дважды.
    const key = { eventId: event.id, daysBefore };
    const { count } = await db.eventReminder.createMany({ data: [key], skipDuplicates: true });
    if (count === 0) continue;

    try {
      const message = buildReminder(event, await getEventItems(db, event.id), daysBefore, now);
      if (!message) {
        result.nothingToSay++;
        continue;
      }
      await api.sendMessage(Number(event.telegramChatId), message.text, {
        entities: message.entities,
        reply_markup: message.keyboard,
        link_preview_options: { is_disabled: true },
      });
      result.sent++;
    } catch (error) {
      result.failed++;
      console.error(`Напоминание по выезду ${event.id} не отправлено:`, error);
      // Бота удалили из группы — повторять незачем. Иначе освобождаем для повторного запуска.
      const gone = error instanceof GrammyError && (error.error_code === 403 || error.error_code === 400);
      if (!gone) await db.eventReminder.deleteMany({ where: key });
    }
  }
  return result;
}

const HEADERS: Record<DaysBefore, string> = {
  3: '⏰ Через 3 дня выезд',
  1: '⏰ Завтра выезд',
  0: '⏰ Сегодня выезд',
};
const MAX_FREE_BUTTONS = 10;
// Длинный список одного раздела не должен вытеснить из сообщения остальных людей.
const MAX_FREE_LINES = 20;
const MAX_ITEMS_PER_PERSON = 10;

/** null — всё собрано или сказать нечего: лишний раз группу не беспокоим. */
export function buildReminder(event: Event, items: ItemView[], daysBefore: DaysBefore, now: Date) {
  const free = items.filter((item) => confirmed(item).length === 0);
  const done = items.filter((item) => item.status === 'packed' || item.status === 'ready').length;
  // За три дня важно, чего ещё нет; накануне — что не лежит в рюкзаке.
  const unfinished = daysBefore === 3 ? ['needed'] : ['needed', 'bought'];
  const left = items.filter((item) => confirmed(item).length > 0 && unfinished.includes(item.status));

  const message = new MessageBuilder();
  message.line(`${HEADERS[daysBefore]}: ${cut(event.title, 100)}`);
  message.line(`🗓 ${formatWhen({ startsAt: event.startsAt!, hasTime: event.hasStartTime }, now)}`);

  if (items.length === 0) {
    if (daysBefore === 0) return null;
    message.line('').line('Список пока пуст. Добавьте, что берём: /add');
  } else if (free.length === 0 && left.length === 0) {
    if (daysBefore !== 1) return null;
    message.line('').line(`🎉 Всё разобрано и упаковано: ${done} из ${items.length}`);
  } else {
    if (free.length > 0) message.line('').line('⚠️ Никто не взял:');
    for (const item of free.slice(0, MAX_FREE_LINES)) {
      const waiting = proposed(item).flatMap((a) => a.user ?? a.candidateName ?? []);
      message.line(`• ${cut(itemTitle(item), 60)}`, ...(waiting.length > 0 ? [' — ждём ответа: ', ...separated(waiting)] : []));
    }
    if (free.length > MAX_FREE_LINES) message.line(`…и ещё ${free.length - MAX_FREE_LINES}`);
    if (left.length > 0) message.line('').line(daysBefore === 3 ? '🛒 Ещё нужно подготовить:' : '🎒 Ещё не упаковано:');
    for (const [user, theirs] of byPerson(left)) {
      const list = theirs
        .slice(0, MAX_ITEMS_PER_PERSON)
        .map((i) => `${cut(itemTitle(i), 60)} (${STATUS[i.status].label.toLowerCase()})`);
      const more = theirs.length - list.length;
      message.line(user, `: ${list.join(', ')}${more > 0 ? ` и ещё ${more}` : ''}`);
    }
    message.line('').line(`Упаковано ${done} из ${items.length}`);
  }

  const keyboard = new InlineKeyboard();
  for (const item of free.slice(0, MAX_FREE_BUTTONS)) {
    keyboard.text(cut(`✋ Беру: ${item.title}`, 40), `l:take:${item.id}`).row();
  }
  keyboard.text('📋 Весь список', `r:list:${event.id}`).text('🔕 Не напоминать', `r:mute:${event.id}`);
  return { text: message.text, entities: message.entities, keyboard };
}

function byPerson(items: ItemView[]): [User, ItemView[]][] {
  const people = new Map<string, [User, ItemView[]]>();
  for (const item of items) {
    for (const { user } of confirmed(item)) {
      if (!user) continue;
      const entry = people.get(user.id) ?? [user, []];
      entry[1].push(item);
      people.set(user.id, entry);
    }
  }
  return [...people.values()];
}

function separated<T>(parts: T[]): (T | string)[] {
  return parts.flatMap((part, index) => (index === 0 ? [part] : [', ', part]));
}

/** Собирает текст с упоминаниями: человек получит уведомление, даже если у него нет ника. */
class MessageBuilder {
  text = '';
  entities: MessageEntity[] = [];
  private full = false;

  line(...parts: (string | User)[]): this {
    if (this.full) return this;
    const line = parts.map((part) => (typeof part === 'string' ? part : personName(part))).join('');
    // Запас до 4096 — на строку про остаток.
    if (this.text.length + line.length > 3900) {
      this.full = true;
      this.text += '\n…полностью: /list';
      return this;
    }
    if (this.text) this.text += '\n';
    for (const part of parts) {
      const value = typeof part === 'string' ? part : personName(part);
      if (typeof part !== 'string') {
        const user = { id: Number(part.telegramId), is_bot: false, first_name: part.firstName };
        this.entities.push({ type: 'text_mention', offset: this.text.length, length: value.length, user });
      }
      this.text += value;
    }
    return this;
  }
}
