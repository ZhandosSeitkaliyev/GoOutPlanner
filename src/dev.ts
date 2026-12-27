// Локальный запуск через polling. На Vercel вместо этого файла работает api/webhook.ts.
import { createBot } from './bot.js';
import { loadConfig } from './config.js';
import { createDb } from './db.js';
import { COMMANDS } from './handlers.js';
import { parserFromConfig } from './llm.js';

const config = loadConfig();
const db = createDb(config.DATABASE_URL);
const bot = createBot(config.BOT_TOKEN, {
  db,
  parseMessage: parserFromConfig(config),
  background: (task) => void task,
});

// bot.start() молча снимает webhook, поэтому с токеном prod-бота запуск сломал бы прод.
const webhook = await bot.api.getWebhookInfo();
if (webhook.url) {
  console.error('У этого бота установлен webhook — похоже на prod-токен. Для разработки нужен dev-бот.');
  process.exit(1);
}

bot.catch(({ ctx, error }) => {
  console.error(`Ошибка в update ${ctx.update.update_id}:`, error);
});

for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.once(signal, () => void bot.stop());
}

await bot.api.setMyCommands(COMMANDS);
await bot.start({ onStart: (me) => console.log(`Бот @${me.username} запущен (polling)`) });
await db.$disconnect();
