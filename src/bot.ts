import { Bot, type BotConfig, type Context } from 'grammy';
import { registerHandlers, type Services } from './handlers.js';
import { claimUpdate, finishUpdate, releaseUpdate } from './updates.js';

/** Общий для polling и webhook бот: отличается только способ доставки update. */
export function createBot(token: string, services: Services, config?: BotConfig<Context>): Bot {
  const { db } = services;
  const bot = new Bot(token, config);

  bot.use(async (ctx, next) => {
    const updateId = ctx.update.update_id;
    const claim = await claimUpdate(db, updateId);
    if (claim === 'done') return;
    // Ошибка → webhook ответит не 200 → Telegram повторит позже, когда исход будет известен.
    if (claim === 'busy') throw new Error(`update ${updateId} уже обрабатывается`);

    try {
      await next();
    } catch (error) {
      await releaseUpdate(db, updateId);
      throw error;
    }
    await finishUpdate(db, updateId);
  });

  registerHandlers(bot, services);
  return bot;
}
