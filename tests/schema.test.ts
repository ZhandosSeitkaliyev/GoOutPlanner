import { afterAll, beforeAll, expect, test } from 'vitest';
import { createDb } from '../src/db.js';
import { TEST_DATABASE_URL } from './test-db.js';

const db = createDb(TEST_DATABASE_URL);
const chatId = -1_001_234_567_890n;
let userId: string;
let itemId: string;

beforeAll(async () => {
  await db.event.deleteMany({ where: { telegramChatId: chatId } });
  const user = await db.user.upsert({
    where: { telegramId: 42 },
    create: { telegramId: 42, firstName: 'Али' },
    update: {},
  });
  const event = await db.event.create({
    data: { telegramChatId: chatId, title: 'Астровыезд', activity: 'astro', createdById: user.id },
  });
  const item = await db.item.create({
    data: { eventId: event.id, title: 'Плов', quantity: 8, unit: 'порций', proposedById: user.id },
  });
  userId = user.id;
  itemId = item.id;
});
afterAll(() => db.$disconnect());

test('новый пункт: «нужно», ответственного нет', async () => {
  const item = await db.item.findUniqueOrThrow({
    where: { id: itemId },
    include: { assignments: true },
  });
  expect(item).toMatchObject({ status: 'needed', source: 'manual', assignments: [] });
});

test('кандидата по имени нельзя подтвердить без самого пользователя', async () => {
  const candidate = await db.assignment.create({
    data: { itemId, candidateName: 'Руслан', proposedById: userId },
  });
  expect(candidate.status).toBe('proposed');
  await expect(
    db.assignment.update({
      where: { id: candidate.id },
      data: { status: 'confirmed', respondedAt: new Date() },
    }),
  ).rejects.toThrow(/assignments_confirmed_by_user_check/);
});

test('назначение без пользователя и без имени невозможно', async () => {
  await expect(db.assignment.create({ data: { itemId, proposedById: userId } })).rejects.toThrow(
    /assignments_who_check/,
  );
});

test('на всех таблицах включён RLS', async () => {
  const open = await db.$queryRaw<{ relname: string }[]>`
    SELECT relname FROM pg_class
    WHERE relnamespace = 'public'::regnamespace AND relkind = 'r'
      AND NOT relrowsecurity AND relname <> '_prisma_migrations'`;
  expect(open).toEqual([]);
});
