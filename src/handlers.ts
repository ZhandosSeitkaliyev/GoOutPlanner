import { type Bot, type Context, GrammyError, type InlineKeyboard } from 'grammy';
import type { Message, User as TelegramUser } from 'grammy/types';
import type { Db } from './db.js';
import { LlmError, type MessageParser } from './llm.js';
import { parseItems } from './parse.js';
import * as planner from './planner.js';
import { type Actor, personName, UserError } from './planner.js';
import * as suggestions from './suggestions.js';
import { PARSES_PER_DAY, refundParse, reserveParse } from './usage.js';
import { saveUser } from './users.js';
import {
  eventList,
  finishQuestion,
  itemCard,
  removalQuestion,
  suggestionList,
  type View,
} from './views.js';

export interface Services {
  db: Db;
  /** Нет ключа OpenRouter — нет разбора; остальной бот работает как обычно. */
  parseMessage?: MessageParser;
  /** Выполнить задачу после ответа Telegram: разбор идёт дольше, чем он готов ждать. */
  background: (task: Promise<void>) => void;
}

export const COMMANDS = [
  { command: 'new', description: 'Создать выезд' },
  { command: 'add', description: 'Добавить вещи в список' },
  { command: 'list', description: 'Что берём и кто ответственный' },
  { command: 'parse', description: 'Найти вещи в сообщении с помощью AI' },
  { command: 'finish', description: 'Завершить выезд' },
  { command: 'help', description: 'Как пользоваться' },
];

const HELP_TEXT = [
  'Я GoOutPlanner — помогаю собраться на выезд и не забыть, кто что берёт.',
  '',
  '/new Астровыезд — создать выезд',
  '/add Плов — 8 порций — добавить вещь; можно сразу несколько, каждую с новой строки',
  '/list — весь список: что никто не взял и что уже готово',
  '/parse — ответь так на сообщение, и AI найдёт в нём вещи и кто их берёт',
  '/finish — завершить выезд',
  '',
  'Вещь считается взятой, только когда человек сам нажал кнопку.',
  '',
  'Про AI: текст сообщения, на которое ответили /parse, уходит внешнему сервису OpenRouter, ' +
    'и бесплатные модели могут на нём обучаться. Остальную переписку бот никуда не отправляет.',
].join('\n');

// По тексту вопроса узнаём, на что отвечают: хранить состояние диалога не нужно.
const ASK_TITLE = 'Как назовём выезд? Ответь на это сообщение.';
const ASK_ITEMS = 'Что добавить? Ответь на это сообщение, каждая вещь — с новой строки.';

/** Больше карточек за раз — уже спам в группе, вместо них показываем список. */
const MAX_CARDS = 3;
const MAX_ITEMS_PER_MESSAGE = 50;

export function registerHandlers(bot: Bot, { db, parseMessage, background }: Services): void {
  bot.use(async (ctx, next) => {
    try {
      await next();
    } catch (error) {
      if (!(error instanceof UserError)) throw error;
      if (ctx.callbackQuery) await notify(ctx, error.message);
      else await ctx.reply(error.message);
    }
  });

  bot.command(['start', 'help'], async (ctx) => {
    await getActor(ctx);
    await ctx.reply(HELP_TEXT);
  });

  bot.command('new', async (ctx) => {
    if (!ctx.match.trim()) return ask(ctx, ASK_TITLE);
    return createEvent(ctx, ctx.match);
  });

  bot.command('add', async (ctx) => {
    if (!ctx.match.trim()) return ask(ctx, ASK_ITEMS);
    return addItems(ctx, ctx.match);
  });

  bot.command('list', async (ctx) => {
    await sendList(ctx, (await getActor(ctx)).chatId);
  });

  bot.command('parse', async (ctx) => {
    const actor = await getActor(ctx);
    if (!parseMessage) throw new UserError('AI-разбор не настроен. Добавь вещи сам: /add');
    const source = await getSource(ctx, ctx.match, actor);
    const event = await planner.requireEvent(db, actor.chatId);
    if (!(await reserveParse(db, actor.chatId))) {
      throw new UserError(
        `Сегодня в этом чате уже было ${PARSES_PER_DAY} AI-разборов, это дневной лимит. Завтра снова можно, а пока добавь вещи сам: /add`,
      );
    }
    const progress = await ctx.reply('🤖 Разбираю… Обычно это до 20 секунд.', {
      reply_parameters: replyTo(source.messageId),
    });

    const show = ({ text, keyboard }: { text: string; keyboard?: InlineKeyboard }) =>
      ctx.api.editMessageText(actor.chatId, progress.message_id, text, {
        reply_markup: keyboard,
        link_preview_options: { is_disabled: true },
      });
    const parse = async () => {
      const result = await parseMessage(source.text).catch(async (error) => {
        await refundParse(db, actor.chatId);
        throw error;
      });
      const { batchId, saved, known } = await suggestions.saveSuggestions(db, actor, event.id, result, source);
      if (saved > 0) {
        await show(suggestionList(await suggestions.getBatch(db, actor.chatId, batchId), known));
      } else {
        await show({
          text: known.length > 0 ? `🤖 Это уже есть в списке: ${known.join(', ')}` : '🤖 Вещей в этом сообщении не нашёл.',
        });
      }
    };
    background(
      parse()
        .catch((error) => show({ text: explainFailure(error) }))
        .then(() => undefined)
        .catch((error) => console.error('Не удалось показать результат разбора:', error)),
    );
  });

  bot.command('finish', async (ctx) => {
    const { chatId } = await getActor(ctx);
    const event = await planner.activeEvent(db, chatId);
    if (!event) throw new UserError('Сейчас нет активного выезда.');
    await send(ctx, finishQuestion(event));
  });

  bot.on('message:migrate_to_chat_id', async (ctx) => {
    await planner.moveChat(db, ctx.chat.id, ctx.message.migrate_to_chat_id);
  });

  bot.on('message:text', async (ctx, next) => {
    const question = ctx.message.reply_to_message;
    if (question?.from?.id !== ctx.me.id) return next();
    if (question.text === ASK_TITLE) return createEvent(ctx, ctx.message.text);
    if (question.text === ASK_ITEMS) return addItems(ctx, ctx.message.text);
    return next();
  });

  bot.callbackQuery(/^f:(yes|no):([0-9a-f-]{36})$/, async (ctx) => {
    const [, answer, eventId = ''] = ctx.match;
    if (answer === 'no') {
      await edit(ctx, 'Хорошо, выезд продолжается.');
      return notify(ctx);
    }
    const event = await planner.finishEvent(db, await getActor(ctx), eventId);
    await edit(ctx, `🏁 «${event.title}» завершён. Новый выезд: /new`);
    return notify(ctx);
  });

  // c — нажали в карточке вещи, l — в общем списке.
  bot.callbackQuery(/^([cl]):([a-z]+):([0-9a-f-]{36})$/, async (ctx) => {
    const [, place, action = '', itemId = ''] = ctx.match;
    const actor = await getActor(ctx);
    const notice = await runAction(action, actor, itemId);

    const item = await planner.getItem(db, actor.chatId, itemId);
    if (!item) {
      const text = action === 'remove' && notice ? notice : 'Этого пункта уже нет в списке';
      if (place === 'c') await edit(ctx, text);
      return notify(ctx, text);
    }
    if (place === 'l' && action === 'take') {
      // Список того выезда, где лежит вещь: активным уже может быть другой.
      const view = eventList(item.event, await planner.getEventItems(db, item.eventId));
      await edit(ctx, view.text, view.keyboard);
    } else if (place === 'l') {
      await send(ctx, itemCard(item));
    } else {
      const view = action === 'ask' ? removalQuestion(item) : itemCard(item);
      await edit(ctx, view.text, view.keyboard);
    }
    return notify(ctx, notice);
  });

  bot.callbackQuery(/^s:(add|no|take|all|none):([0-9a-f-]{36})$/, async (ctx) => {
    const [, action = '', id = ''] = ctx.match;
    const actor = await getActor(ctx);
    const whole = action === 'all' || action === 'none';
    const suggestion = whole ? null : await suggestions.getSuggestion(db, actor.chatId, id);
    if (!whole && !suggestion) return notify(ctx, 'Этого предложения уже нет');

    let notice: string;
    if (action === 'take') {
      notice = suggestion?.itemId
        ? await planner.takeItem(db, actor, suggestion.itemId)
        : 'Этого пункта уже нет в списке';
    } else {
      const decision = action === 'add' || action === 'all' ? 'apply' : 'dismiss';
      notice = await suggestions.decide(db, actor, whole ? { batchId: id } : { id }, decision);
    }

    const batch = await suggestions.getBatch(db, actor.chatId, suggestion?.batchId ?? id);
    if (batch.length > 0) {
      const view = suggestionList(batch);
      await edit(ctx, view.text, view.keyboard);
    }
    return notify(ctx, notice);
  });

  // Незнакомая кнопка (например, из старой версии): убираем «часики».
  bot.on('callback_query:data', (ctx) => notify(ctx));

  async function runAction(action: string, actor: Actor, itemId: string) {
    switch (action) {
      case 'take':
        return planner.takeItem(db, actor, itemId);
      case 'also':
        return planner.takeItem(db, actor, itemId, { together: true });
      case 'drop':
        return planner.dropItem(db, actor, itemId);
      case 'remove':
        return planner.removeItem(db, actor, itemId);
      case 'needed':
      case 'bought':
      case 'packed':
      case 'ready':
        return planner.setItemStatus(db, actor, itemId, action);
      default:
        return undefined; // ask, show, open — только показать
    }
  }

  async function createEvent(ctx: Context, title: string) {
    const event = await planner.createEvent(db, await getActor(ctx), title);
    await ctx.reply(`🗓 Создан выезд «${event.title}».\n\nДобавляй вещи: /add Плов — 8 порций`);
  }

  async function addItems(ctx: Context, text: string) {
    const actor = await getActor(ctx);
    const parsed = parseItems(text);
    if (parsed.length === 0) throw new UserError('Не вижу ни одной вещи. Пример: /add Плов — 8 порций');
    if (parsed.length > MAX_ITEMS_PER_MESSAGE) {
      throw new UserError(`За раз можно добавить до ${MAX_ITEMS_PER_MESSAGE} вещей.`);
    }
    const { added, duplicates } = await planner.addItems(db, actor, parsed);

    if (duplicates.length > 0) await ctx.reply(`Уже есть в списке: ${duplicates.join(', ')}`.slice(0, 4000));
    if (added.length > MAX_CARDS) return sendList(ctx, actor.chatId);
    for (const itemId of added) {
      const item = await planner.getItem(db, actor.chatId, itemId);
      if (item) await send(ctx, itemCard(item));
    }
  }

  async function sendList(ctx: Context, chatId: number) {
    const { event, items } = await planner.getList(db, chatId);
    await send(ctx, eventList(event, items));
  }

  /** Что разбирать: текст после команды или сообщение, на которое ответили. */
  async function getSource(ctx: Context, typed: string, actor: Actor): Promise<suggestions.Source> {
    if (typed.trim() && ctx.from) {
      const name = [ctx.from.first_name, ctx.from.last_name].filter(Boolean).join(' ');
      return { text: typed.trim(), messageId: ctx.msgId, author: { userId: actor.userId, name } };
    }
    const message = ctx.message?.reply_to_message;
    // Человек мог выделить только часть сообщения.
    const text = (ctx.message?.quote?.text ?? message?.text ?? message?.caption)?.trim();
    if (!message || !text) {
      throw new UserError('Ответь командой /parse на сообщение с текстом, и я найду в нём вещи.');
    }
    if (message.from?.id === ctx.me.id) throw new UserError('Это моё сообщение. Ответь /parse на сообщение человека.');
    return { text, messageId: message.message_id, author: await getAuthor(message) };
  }

  async function getAuthor(message: Message): Promise<suggestions.Source['author']> {
    const origin = message.forward_origin;
    if (origin?.type === 'hidden_user') return { name: origin.sender_user_name };
    let user: TelegramUser | undefined;
    if (origin?.type === 'user') user = origin.sender_user;
    // Канал или анонимный админ: «я возьму» не к кому отнести.
    else if (!origin && !message.sender_chat) user = message.from;
    if (!user || user.is_bot) return undefined;
    const saved = await saveUser(db, user);
    return { userId: saved.id, name: personName(saved) };
  }

  async function getActor(ctx: Context): Promise<Actor> {
    if (!ctx.chat || !ctx.from) throw new UserError('Эта команда работает только в чате.');
    // Анонимный админ пишет от имени группы: непонятно, кто именно берёт вещь.
    if (!ctx.callbackQuery && ctx.senderChat) {
      throw new UserError('Не вижу, кто пишет. Отключи анонимность администратора и повтори.');
    }
    const user = await saveUser(db, ctx.from);
    return { userId: user.id, chatId: ctx.chat.id };
  }
}

async function ask(ctx: Context, question: string) {
  await ctx.reply(question, {
    reply_markup: { force_reply: true, selective: true },
    reply_parameters: replyTo(ctx.msgId),
  });
}

function replyTo(messageId?: number) {
  return messageId ? { message_id: messageId, allow_sending_without_reply: true } : undefined;
}

function explainFailure(error: unknown): string {
  if (error instanceof UserError) return error.message;
  console.error('Разбор не удался:', error);
  const manual = 'Добавь вещи сам: /add';
  if (error instanceof LlmError) {
    if (error.reason === 'quota') return `🤖 На сегодня бесплатные запросы к AI закончились. ${manual}`;
    if (error.reason === 'busy') return `🤖 AI сейчас перегружен. Попробуй через пару минут. ${manual}`;
  }
  return `🤖 Не получилось разобрать сообщение. ${manual}`;
}

async function send(ctx: Context, { text, keyboard }: View) {
  await ctx.reply(text, { reply_markup: keyboard, link_preview_options: { is_disabled: true } });
}

async function edit(ctx: Context, text: string, keyboard?: InlineKeyboard) {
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

async function notify(ctx: Context, text?: string) {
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
