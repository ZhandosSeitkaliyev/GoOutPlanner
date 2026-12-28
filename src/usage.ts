import type { Db } from './db.js';

/** Бесплатных запросов к AI около 50 в день на всего бота: один чат не должен съесть все. */
export const PARSES_PER_DAY = 15;

/** Занимает один разбор. false — чат исчерпал дневной лимит. Сутки по UTC, как у OpenRouter. */
export async function reserveParse(db: Db, chatId: number): Promise<boolean> {
  // Одним запросом: одновременные /parse не проскочат сверх лимита.
  const reserved = await db.$executeRaw`
    INSERT INTO ai_usage (chat_id, day, count) VALUES (${chatId}, (now() AT TIME ZONE 'utc')::date, 1)
    ON CONFLICT (chat_id, day) DO UPDATE SET count = ai_usage.count + 1
    WHERE ai_usage.count < ${PARSES_PER_DAY}`;
  return reserved === 1;
}

/** AI не ответил — разбор не засчитываем. */
export async function refundParse(db: Db, chatId: number): Promise<void> {
  await db.$executeRaw`
    UPDATE ai_usage SET count = count - 1
    WHERE chat_id = ${chatId} AND day = (now() AT TIME ZONE 'utc')::date AND count > 0`;
}

export async function forgetOldUsage(db: Db): Promise<number> {
  const weekAgo = new Date(Date.now() - 7 * 24 * 60 * 60 * 1000);
  const { count } = await db.aiUsage.deleteMany({ where: { day: { lt: weekAgo } } });
  return count;
}
