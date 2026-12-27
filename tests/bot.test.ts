import type { Update } from 'grammy/types';
import { afterAll, beforeEach, expect, test } from 'vitest';
import { forgetOldUpdates } from '../src/updates.js';
import { createTestBot, db } from './helpers.js';

// Больше 2^32: такие id у новых аккаунтов Telegram.
const telegramId = 8_000_000_001;

function startUpdate(updateId: number, firstName = 'Руслан'): Update {
  return {
    update_id: updateId,
    message: {
      message_id: 1,
      date: 0,
      chat: { id: 77, type: 'private', first_name: firstName },
      from: { id: telegramId, is_bot: false, first_name: firstName, language_code: 'ru' },
      text: '/start',
      entities: [{ type: 'bot_command', offset: 0, length: 6 }],
    },
  };
}

beforeEach(async () => {
  // Только своё: другие тесты идут параллельно в этой же базе.
  await db.processedUpdate.deleteMany({ where: { updateId: { lt: 1000 } } });
  await db.user.deleteMany({ where: { telegramId } });
});
afterAll(() => db.$disconnect());

test('/start отвечает и сохраняет пользователя', async () => {
  const { bot, sent } = createTestBot();
  await bot.handleUpdate(startUpdate(1));
  expect(sent).toMatchObject([{ method: 'sendMessage', payload: { chat_id: 77 } }]);
  expect(await db.user.findMany({ where: { telegramId } })).toMatchObject([
    { telegramId: BigInt(telegramId), firstName: 'Руслан', language: 'ru' },
  ]);
});

test('повторный /start обновляет профиль, а не создаёт второго пользователя', async () => {
  const { bot } = createTestBot();
  await bot.handleUpdate(startUpdate(1));
  await bot.handleUpdate(startUpdate(2, 'Руслан А.'));
  expect(await db.user.findMany({ where: { telegramId } })).toMatchObject([{ firstName: 'Руслан А.' }]);
});

test('повтор того же update не обрабатывается второй раз', async () => {
  const { bot, sent } = createTestBot();
  await bot.handleUpdate(startUpdate(1));
  await bot.handleUpdate(startUpdate(1));
  expect(sent).toHaveLength(1);
});

test('одновременная доставка одного update даёт один ответ', async () => {
  const { bot, sent } = createTestBot();
  await Promise.allSettled(Array.from({ length: 5 }, () => bot.handleUpdate(startUpdate(1))));
  expect(sent).toHaveLength(1);
});

test('после ошибки повтор от Telegram обрабатывается', async () => {
  const { bot, sent } = createTestBot({ failFirstCall: true });
  await expect(bot.handleUpdate(startUpdate(1))).rejects.toThrow();
  expect(sent).toHaveLength(0);
  await bot.handleUpdate(startUpdate(1));
  expect(sent).toHaveLength(1);
});

test('зависшую обработку можно забрать, свежую — нет', async () => {
  const { bot, sent } = createTestBot();
  await db.processedUpdate.create({ data: { updateId: 1 } });
  await expect(bot.handleUpdate(startUpdate(1))).rejects.toThrow(/уже обрабатывается/);

  await db.processedUpdate.update({
    where: { updateId: 1 },
    data: { claimedAt: new Date(Date.now() - 10 * 60_000) },
  });
  await bot.handleUpdate(startUpdate(1));
  expect(sent).toHaveLength(1);
});

test('старые update забываются, недавние остаются', async () => {
  const daysAgo = (days: number) => new Date(Date.now() - days * 24 * 60 * 60 * 1000);
  await db.processedUpdate.createMany({
    data: [
      { updateId: 1, claimedAt: daysAgo(8) },
      { updateId: 2, claimedAt: daysAgo(1) },
    ],
  });
  await forgetOldUpdates(db);
  const left = await db.processedUpdate.findMany({ where: { updateId: { in: [1, 2] } } });
  expect(left.map((u) => u.updateId)).toEqual([2n]);
});
