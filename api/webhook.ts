import { webhookCallback } from 'grammy';
import { createBot } from '../src/bot.js';
import { loadConfig } from '../src/config.js';
import { createDb } from '../src/db.js';

const secretToken = process.env.WEBHOOK_SECRET;
// Без секрета кто угодно мог бы слать поддельные update от имени Telegram.
if (!secretToken) throw new Error('Не задан WEBHOOK_SECRET');

const config = loadConfig();
const bot = createBot(config.BOT_TOKEN, createDb(config.DATABASE_URL));

export const POST = webhookCallback(bot, 'std/http', { secretToken });
