import { waitUntil } from '@vercel/functions';
import { webhookCallback } from 'grammy';
import { createBot } from '../src/bot.js';
import { loadConfig } from '../src/config.js';
import { createDb } from '../src/db.js';
import { parserFromConfig } from '../src/llm.js';

const secretToken = process.env.WEBHOOK_SECRET;
// Без секрета кто угодно мог бы слать поддельные update от имени Telegram.
if (!secretToken) throw new Error('Не задан WEBHOOK_SECRET');

const config = loadConfig();
const bot = createBot(config.BOT_TOKEN, {
  db: createDb(config.DATABASE_URL),
  parseMessage: parserFromConfig(config),
  // Функция живёт после ответа Telegram, пока не закончится разбор (не дольше maxDuration).
  background: waitUntil,
});

export const POST = webhookCallback(bot, 'std/http', { secretToken });
