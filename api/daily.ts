import { loadConfig } from '../src/config.js';
import { createDb } from '../src/db.js';
import { forgetOldUpdates } from '../src/updates.js';
import { forgetOldUsage } from '../src/usage.js';

const cronSecret = process.env.CRON_SECRET;
if (!cronSecret) throw new Error('Не задан CRON_SECRET');

const db = createDb(loadConfig().DATABASE_URL);

/**
 * Раз в день по расписанию Vercel: чистит старые update_id и счётчики AI.
 * Заодно бесплатный Supabase не засыпает — ему нужен хотя бы один запрос в неделю.
 */
export async function GET(request: Request): Promise<Response> {
  if (request.headers.get('authorization') !== `Bearer ${cronSecret}`) {
    return new Response('Unauthorized', { status: 401 });
  }
  return Response.json({ updates: await forgetOldUpdates(db), usage: await forgetOldUsage(db) });
}
