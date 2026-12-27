// Подключает бота к Vercel: npm run webhook:set -- https://<домен>
import { Bot } from 'grammy';
import { COMMANDS } from '../src/handlers.js';

const { BOT_TOKEN, WEBHOOK_SECRET } = process.env;
const origin = process.argv[2];
if (!BOT_TOKEN || !WEBHOOK_SECRET || !origin?.startsWith('https://')) {
  console.error('Нужны BOT_TOKEN и WEBHOOK_SECRET в .env.supabase и адрес: npm run webhook:set -- https://<домен>');
  process.exit(1);
}

const { api } = new Bot(BOT_TOKEN);
await api.setMyCommands(COMMANDS);
await api.setWebhook(new URL('/api/webhook', origin).href, {
  secret_token: WEBHOOK_SECRET,
  allowed_updates: ['message', 'callback_query'],
});
const { url, pending_update_count, last_error_message } = await api.getWebhookInfo();
console.log({ url, pending_update_count, last_error_message });
