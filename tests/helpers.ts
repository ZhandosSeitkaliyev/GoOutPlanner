import { randomInt } from 'node:crypto';
import type { BotConfig, Context } from 'grammy';
import type { InlineKeyboardButton, Message, Update } from 'grammy/types';
import { createBot } from '../src/bot.js';
import { createDb } from '../src/db.js';
import { LlmError, type Mention, type MessageParser } from '../src/llm.js';
import { sendReminders } from '../src/reminders.js';
import { TEST_DATABASE_URL } from './test-db.js';

type BotInfo = NonNullable<BotConfig<Context>['botInfo']>;
const botInfo = { id: 1, is_bot: true, first_name: 'Test', username: 'test_bot' } as BotInfo;

export const db = createDb(TEST_DATABASE_URL);

export interface Sent {
  method: string;
  payload: Record<string, any>;
}

const failures = new Map<number, Error>();

/** Бот без сети: исходящие вызовы Telegram API складываются в sent. */
export function createTestBot({ failFirstCall = false, parseMessage }: { failFirstCall?: boolean; parseMessage?: MessageParser } = {}) {
  const sent: Sent[] = [];
  const tasks: Promise<void>[] = [];
  const bot = createBot('1:test', { db, parseMessage, background: (task) => tasks.push(task) }, { botInfo });
  let shouldFail = failFirstCall;
  bot.api.config.use(async (_prev, method, payload) => {
    if (shouldFail) {
      shouldFail = false;
      throw new Error('Telegram недоступен');
    }
    checkTelegramLimits(payload);
    const failure = failures.get((payload as any).chat_id);
    if (failure) {
      failures.delete((payload as any).chat_id);
      throw failure;
    }
    sent.push({ method, payload });
    return { ok: true, result: method === 'sendMessage' ? { message_id: 500 } : true } as never;
  });
  return { bot, sent, tasks };
}

/** То, что настоящий Telegram отклонил бы с ошибкой. */
function checkTelegramLimits(payload: Record<string, any>) {
  if (payload.text !== undefined && (payload.text.length === 0 || payload.text.length > 4096)) {
    throw new Error(`Telegram не примет текст длиной ${payload.text.length}`);
  }
  const buttons: any[] = payload.reply_markup?.inline_keyboard?.flat() ?? [];
  if (buttons.length > 100) throw new Error(`Слишком много кнопок: ${buttons.length}`);
  for (const { text, callback_data } of buttons) {
    if (!text || Buffer.byteLength(callback_data) > 64) throw new Error(`Плохая кнопка: ${text} ${callback_data}`);
  }
}

export type Person = { id: number; name: string };

/** Группа в Telegram: люди пишут и жмут кнопки, методы возвращают ответы бота. */
export function createGroup() {
  /** Что «ответит» AI на следующий /parse. */
  const ai: { answer: Partial<Mention>[] | LlmError; asked: string[] } = { answer: [], asked: [] };
  const { bot, sent, tasks } = createTestBot({
    parseMessage: async (text) => {
      ai.asked.push(text);
      if (ai.answer instanceof LlmError) throw ai.answer;
      const empty = { title: '', quantity: null, unit: null, who: 'nobody', person: null } as const;
      return { model: 'test', mentions: ai.answer.map((mention) => ({ ...empty, ...mention })) };
    },
  });
  // Случайные id: файлы с тестами идут параллельно в одной базе.
  let chatId = -randomInt(1_000_000_000, 100_000_000_000);
  let updateId = randomInt(1_000_000_000, 200_000_000_000);
  const chat = () => ({ id: chatId, type: 'supergroup' as const, title: 'Друзья' });
  const from = (p: Person) => ({ id: p.id, is_bot: false, first_name: p.name });

  async function deliver(update: Omit<Update, 'update_id'>) {
    const before = sent.length;
    await bot.handleUpdate({ update_id: updateId++, ...update } as Update);
    await Promise.all(tasks.splice(0));
    return sent.slice(before);
  }

  return {
    ai,
    /** Запуск ежедневного расписания в указанный момент; возвращает сообщения этой группе. */
    async remind(now: Date) {
      const before = sent.length;
      const result = await sendReminders(db, bot.api, now);
      return { result, messages: sent.slice(before).filter((m) => m.payload.chat_id === chatId) };
    },
    /** Следующий вызов Telegram с этим чатом вернёт ошибку. */
    failNext(error: Error) {
      failures.set(chatId, error);
    },
    get chatId() {
      return chatId;
    },
    person: (name: string): Person => ({ id: randomInt(1_000_000_000, 100_000_000_000), name }),
    say(person: Person, text: string, extra: Partial<Message> = {}) {
      const command = /^\/\w+/.exec(text)?.[0];
      return deliver({
        message: {
          message_id: 1,
          date: 0,
          chat: chat(),
          from: from(person),
          text,
          ...(command && { entities: [{ type: 'bot_command', offset: 0, length: command.length }] }),
          ...extra,
        } as never,
      });
    },
    /** by отвечает /parse на сообщение author. */
    parse(by: Person, author: Person, text: string, extra: Partial<Message> = {}) {
      const original = { message_id: 7, date: 0, chat: chat(), from: from(author), text, ...extra };
      return this.say(by, '/parse', { reply_to_message: original as never });
    },
    press(person: Person, button: string, extra: Partial<Message> = {}) {
      return deliver({
        callback_query: {
          id: '1',
          chat_instance: '1',
          from: from(person),
          data: button,
          message: { message_id: 2, date: 1, chat: chat(), text: '…', ...extra },
        } as never,
      });
    },
    async migrate(newChatId: number) {
      await deliver({
        message: { message_id: 3, date: 0, chat: chat(), migrate_to_chat_id: newChatId } as never,
      });
      chatId = newChatId;
    },
  };
}

/** callback_data кнопки, в подписи которой есть текст. */
export function button(messages: Sent[], label: string): string {
  const rows: InlineKeyboardButton[][] = messages.flatMap(
    (m) => m.payload.reply_markup?.inline_keyboard ?? [],
  );
  const found = rows.flat().find((b) => b.text.includes(label));
  if (!found || !('callback_data' in found)) throw new Error(`Нет кнопки «${label}»`);
  return found.callback_data;
}

export function texts(messages: Sent[]): string {
  return messages.map((m) => m.payload.text ?? '').join('\n---\n').replaceAll('\u00a0', ' ');
}
