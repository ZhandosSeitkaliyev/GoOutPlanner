import type { User as TelegramUser } from 'grammy/types';
import type { Db } from './db.js';

export async function saveUser(db: Db, from: TelegramUser) {
  const profile = {
    username: from.username ?? null,
    firstName: from.first_name,
    lastName: from.last_name ?? null,
    language: from.language_code ?? null,
  };
  return db.user.upsert({
    where: { telegramId: from.id },
    create: { telegramId: from.id, ...profile },
    update: profile,
  });
}
