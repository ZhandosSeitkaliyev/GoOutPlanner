import type { Db } from './db.js';

/** Через сколько секунд незавершённая обработка считается упавшей. */
const STALE_AFTER_SECONDS = 90;

export type ClaimResult = 'claimed' | 'done' | 'busy';

/**
 * Атомарно забирает update в обработку.
 * done — уже обработан, busy — прямо сейчас обрабатывается другим вызовом.
 */
export async function claimUpdate(db: Db, updateId: number): Promise<ClaimResult> {
  const claimed = await db.$executeRaw`
    INSERT INTO processed_updates (update_id) VALUES (${updateId})
    ON CONFLICT (update_id) DO UPDATE SET claimed_at = now()
    WHERE processed_updates.finished_at IS NULL
      AND processed_updates.claimed_at < now() - make_interval(secs => ${STALE_AFTER_SECONDS}::int)`;
  if (claimed === 1) return 'claimed';

  const row = await db.processedUpdate.findUnique({ where: { updateId } });
  return row?.finishedAt ? 'done' : 'busy';
}

export async function finishUpdate(db: Db, updateId: number): Promise<void> {
  await db.processedUpdate.update({ where: { updateId }, data: { finishedAt: new Date() } });
}

/** После ошибки отпускаем update, чтобы повтор от Telegram его обработал. */
export async function releaseUpdate(db: Db, updateId: number): Promise<void> {
  await db.processedUpdate.deleteMany({ where: { updateId, finishedAt: null } });
}

/** Telegram хранит недоставленные update не дольше суток: старые id больше не пригодятся. */
export async function forgetOldUpdates(db: Db): Promise<number> {
  const weekAgo = new Date(Date.now() - 7 * 24 * 60 * 60 * 1000);
  const { count } = await db.processedUpdate.deleteMany({ where: { claimedAt: { lt: weekAgo } } });
  return count;
}
