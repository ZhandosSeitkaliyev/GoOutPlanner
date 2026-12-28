import { Api } from 'grammy';
import { loadConfig } from '../src/config.js';
import { createDb } from '../src/db.js';
import { sendReminders } from '../src/reminders.js';
import { forgetOldUpdates } from '../src/updates.js';
import { forgetOldUsage } from '../src/usage.js';

const cronSecret = process.env.CRON_SECRET;
if (!cronSecret) throw new Error('Не задан CRON_SECRET');

const config = loadConfig();
const db = createDb(config.DATABASE_URL);
const api = new Api(config.BOT_TOKEN);

/**
 * Раз в день по расписанию Vercel: рассылает напоминания, чистит старые update_id и счётчики AI.
 * Заодно бесплатный Supabase не засыпает — ему нужен хотя бы один запрос в неделю.
 */
export async function GET(request: Request): Promise<Response> {
  if (request.headers.get('authorization') !== `Bearer ${cronSecret}`) {
    return new Response('Unauthorized', { status: 401 });
  }
  const reminders = await sendReminders(db, api, new Date());
  return Response.json({ reminders, updates: await forgetOldUpdates(db), usage: await forgetOldUsage(db) });
}
