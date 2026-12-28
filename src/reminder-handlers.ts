import type { Bot, Context } from 'grammy';
import { InlineKeyboard } from 'grammy';
import { daysUntil, formatWhen, parseWhen, type When } from './dates.js';
import type { Db } from './db.js';
import { getEventItems, requireEvent, UserError } from './planner.js';
import { muteReminders, setWhen, upcomingReminders } from './reminders.js';
import { ask, edit, editKeyboard, getActor, notify } from './telegram.js';
import { eventList } from './views.js';

const ASK_WHEN = 'Когда выезжаем? Ответь на это сообщение, например: 15 января 18:00';
const REMINDER_NAMES = { 3: 'за 3 дня', 1: 'накануне', 0: 'в день выезда' } as const;

export function registerReminders(bot: Bot, db: Db): void {
  bot.command('when', async (ctx) => {
    if (ctx.match.trim()) return schedule(ctx, ctx.match);
    const { chatId } = await getActor(db, ctx);
    const event = await requireEvent(db, chatId);
    if (!event.startsAt) return ask(ctx, ASK_WHEN);
    const when = { startsAt: event.startsAt, hasTime: event.hasStartTime };
    await ctx.reply(
      `${describe(event.title, when, event.remindersMuted)}\n\nПоменять дату: /when 15 января 18:00`,
    );
  });

  bot.on('message:text', async (ctx, next) => {
    const question = ctx.message.reply_to_message;
    if (question?.from?.id !== ctx.me.id || question.text !== ASK_WHEN) return next();
    if (ctx.message.text.startsWith('/')) return next();
    return schedule(ctx, ctx.message.text);
  });

  bot.callbackQuery(/^r:(mute|unmute|list):([0-9a-f-]{36})$/, async (ctx) => {
    const [, action, eventId = ''] = ctx.match;
    const actor = await getActor(db, ctx);

    if (action === 'list') {
      const event = await db.event.findFirst({ where: { id: eventId, telegramChatId: actor.chatId } });
      if (!event) return notify(ctx, 'Этого выезда уже нет');
      const view = eventList(event, await getEventItems(db, eventId));
      await edit(ctx, view.text, view.keyboard);
      return notify(ctx);
    }

    const notice = await muteReminders(db, actor, eventId, action === 'mute');
    // Текст напоминания оставляем, меняем только саму кнопку.
    const rows = ctx.callbackQuery.message?.reply_markup?.inline_keyboard ?? [];
    const toggled = action === 'mute' ? ['🔔 Снова напоминать', 'unmute'] : ['🔕 Не напоминать', 'mute'];
    const button = InlineKeyboard.text(toggled[0]!, `r:${toggled[1]}:${eventId}`);
    const updated = rows.map((row) =>
      row.map((b) => ('callback_data' in b && b.callback_data === ctx.callbackQuery.data ? button : b)),
    );
    if (updated.length > 0) await editKeyboard(ctx, new InlineKeyboard(updated));
    return notify(ctx, notice);
  });

  async function schedule(ctx: Context, text: string) {
    const actor = await getActor(db, ctx);
    const when = parseWhen(text, new Date());
    if (when === 'past') throw new UserError('Эта дата уже прошла. Напиши будущую: /when 15 января 18:00');
    if (!when) throw new UserError('Не понял дату. Напиши, например: /when 15 января 18:00 или /when в субботу в 7 утра');
    const event = await setWhen(db, actor, when);
    await ctx.reply(describe(event.title, when, false));
  }
}

function describe(title: string, when: When, muted: boolean): string {
  const now = new Date();
  const date = `📅 ${title}: ${formatWhen(when, now)}${when.hasTime ? ' по времени Казахстана' : ''}`;
  if (daysUntil(when.startsAt, now) < 0 || (when.hasTime && when.startsAt <= now)) return `${date}\nЭта дата уже прошла.`;
  if (muted) return `${date}\n🔕 Напоминания выключены. Включить — задай дату заново.`;
  const upcoming = upcomingReminders(when, now).map((days) => REMINDER_NAMES[days]);
  if (upcoming.length === 0) return `${date}\nДо выезда мало времени, напомнить не успею. Что осталось: /list`;
  const days = new Intl.ListFormat('ru').format(upcoming);
  return `${date}\n⏰ Напомню, что ещё не собрано: ${days} — утром, примерно в 10–11.`;
}
