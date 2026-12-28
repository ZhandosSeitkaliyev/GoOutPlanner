import { type Context, GrammyError, type InlineKeyboard } from 'grammy';
import type { Db } from './db.js';
import { type Actor, UserError } from './planner.js';
import { saveUser } from './users.js';

export interface View {
  text: string;
  keyboard: InlineKeyboard;
}

export async function getActor(db: Db, ctx: Context): Promise<Actor> {
  if (!ctx.chat || !ctx.from) throw new UserError('Эта команда работает только в чате.');
  // Анонимный админ пишет от имени группы: непонятно, кто именно берёт вещь.
  if (!ctx.callbackQuery && ctx.senderChat) {
    throw new UserError('Не вижу, кто пишет. Отключи анонимность администратора и повтори.');
  }
  const user = await saveUser(db, ctx.from);
  return { userId: user.id, chatId: ctx.chat.id };
}

export async function ask(ctx: Context, question: string) {
  await ctx.reply(question, {
    reply_markup: { force_reply: true, selective: true },
    reply_parameters: replyTo(ctx.msgId),
  });
}

export function replyTo(messageId?: number) {
  return messageId ? { message_id: messageId, allow_sending_without_reply: true } : undefined;
}

export async function send(ctx: Context, { text, keyboard }: View) {
  await ctx.reply(text, { reply_markup: keyboard, link_preview_options: { is_disabled: true } });
}

export async function edit(ctx: Context, text: string, keyboard?: InlineKeyboard) {
  try {
    await ctx.editMessageText(text, {
      reply_markup: keyboard,
      link_preview_options: { is_disabled: true },
    });
  } catch (error) {
    // Нажали то, что уже отмечено: текст не изменился, это не ошибка.
    if (!isTelegramError(error, 'message is not modified')) throw error;
  }
}

export async function editKeyboard(ctx: Context, keyboard: InlineKeyboard) {
  try {
    await ctx.editMessageReplyMarkup({ reply_markup: keyboard });
  } catch (error) {
    if (!isTelegramError(error, 'message is not modified')) throw error;
  }
}

export async function notify(ctx: Context, text?: string) {
  try {
    await ctx.answerCallbackQuery(text ? { text: text.slice(0, 200) } : undefined);
  } catch (error) {
    // Ответ опоздал (Telegram ждёт недолго), но само действие уже выполнено.
    if (!isTelegramError(error, 'query is too old')) throw error;
  }
}

function isTelegramError(error: unknown, text: string): boolean {
  return error instanceof GrammyError && error.description.includes(text);
}
