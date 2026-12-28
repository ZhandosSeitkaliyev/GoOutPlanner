import type { Db } from './db.js';
import { Prisma, type ItemStatus } from './generated/prisma/client.js';
import { MAX_TITLE, type ParsedItem } from './parse.js';

/** Отказ, который нужно показать человеку. Это не сбой: повторять update не надо. */
export class UserError extends Error {}

export type Tx = Prisma.TransactionClient;

export const itemInclude = {
  event: true,
  assignments: {
    where: { status: { in: ['confirmed', 'proposed'] } },
    include: { user: true },
    orderBy: { respondedAt: 'asc' },
  },
} satisfies Prisma.ItemInclude;

export type ItemView = Prisma.ItemGetPayload<{ include: typeof itemInclude }>;

/** Кто и из какого чата действует. Пункты других чатов ему недоступны. */
export interface Actor {
  userId: string;
  chatId: number;
}

export function activeEvent(db: Db | Tx, chatId: number) {
  return db.event.findFirst({
    where: { telegramChatId: chatId, status: 'active' },
    orderBy: { createdAt: 'desc' },
  });
}

export async function requireEvent(db: Db | Tx, chatId: number) {
  const event = await activeEvent(db, chatId);
  if (!event) throw new UserError('Сейчас нет активного выезда. Создай его: /new Название');
  return event;
}

export async function createEvent(db: Db, actor: Actor, rawTitle: string) {
  const title = rawTitle.trim().replace(/\s+/g, ' ');
  if (title.length > MAX_TITLE) throw new UserError(`Название длиннее ${MAX_TITLE} символов, сократи его.`);

  return db.$transaction(async (tx) => {
    // Два одновременных /new не должны создать два активных выезда.
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(${actor.chatId}::bigint)`;
    const current = await activeEvent(tx, actor.chatId);
    if (current) {
      throw new UserError(`Сейчас идёт «${current.title}». Сначала заверши его: /finish`);
    }
    const event = await tx.event.create({
      data: {
        telegramChatId: actor.chatId,
        title,
        createdById: actor.userId,
        participants: { create: { userId: actor.userId, role: 'organizer' } },
      },
    });
    await audit(tx, event.id, actor, 'event', event.id, 'created', undefined, { title });
    return event;
  });
}

export async function finishEvent(db: Db, actor: Actor, eventId: string) {
  return db.$transaction(async (tx) => {
    const { count } = await tx.event.updateMany({
      where: { id: eventId, telegramChatId: actor.chatId, status: 'active' },
      data: { status: 'archived' },
    });
    if (count === 0) throw new UserError('Этот выезд уже завершён.');
    await audit(tx, eventId, actor, 'event', eventId, 'archived');
    return tx.event.findUniqueOrThrow({ where: { id: eventId } });
  });
}

export async function addItems(db: Db, actor: Actor, items: ParsedItem[]) {
  if (items.some((item) => item.title.length > MAX_TITLE)) {
    throw new UserError(`Название пункта длиннее ${MAX_TITLE} символов, сократи его.`);
  }
  return db.$transaction(async (tx) => {
    const event = await requireEvent(tx, actor.chatId);
    await tx.$executeRaw`SELECT 1 FROM events WHERE id = ${event.id}::uuid FOR UPDATE`;
    await join(tx, event.id, actor.userId);

    const existing = await tx.item.findMany({ where: { eventId: event.id }, select: { title: true } });
    const known = new Set(existing.map((item) => item.title.toLowerCase()));
    const added: string[] = [];
    const duplicates: string[] = [];

    for (const { title, quantity, unit } of items) {
      if (known.has(title.toLowerCase())) {
        duplicates.push(title);
        continue;
      }
      known.add(title.toLowerCase());
      const item = await tx.item.create({
        data: { eventId: event.id, title, quantity, unit, proposedById: actor.userId },
      });
      await audit(tx, event.id, actor, 'item', item.id, 'created', undefined, { title, quantity, unit });
      added.push(item.id);
    }
    return { event, added, duplicates };
  });
}

export function getItem(db: Db, chatId: number, itemId: string): Promise<ItemView | null> {
  return db.item.findFirst({
    where: { id: itemId, event: { telegramChatId: chatId } },
    include: itemInclude,
  });
}

export async function getList(db: Db, chatId: number) {
  const event = await requireEvent(db, chatId);
  return { event, items: await getEventItems(db, event.id) };
}

export function getEventItems(db: Db, eventId: string): Promise<ItemView[]> {
  return db.item.findMany({
    where: { eventId },
    include: itemInclude,
    orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
  });
}

/** together — человек видел, что вещь уже кто-то берёт, и присоединяется осознанно. */
export function takeItem(db: Db, actor: Actor, itemId: string, { together = false } = {}) {
  return changeItem(db, actor, itemId, async (tx, item) => {
    if (isAssigned(item, actor.userId)) return 'Это уже за тобой';
    if (confirmed(item).length > 0 && !together) return `Уже берёт ${assigneeNames(item)}`;
    await confirmAssignment(tx, actor, item);
    return `Записал за тобой: ${item.title}`;
  });
}

export function dropItem(db: Db, actor: Actor, itemId: string) {
  return changeItem(db, actor, itemId, async (tx, item) => {
    const mine = item.assignments.find((a) => a.userId === actor.userId);
    if (!mine) return 'Эта вещь и так не за тобой';
    await tx.assignment.update({
      where: { itemId_userId: { itemId, userId: actor.userId } },
      data: { status: 'declined', respondedAt: new Date() },
    });
    // Ушёл последний ответственный — купленное или упакованное им в план больше не засчитываем.
    const wasLast = mine.status === 'confirmed' && confirmed(item).length === 1;
    if (wasLast && item.status !== 'needed') {
      await tx.item.update({ where: { id: itemId }, data: { status: 'needed' } });
    }
    await audit(tx, item.eventId, actor, 'item', itemId, 'dropped', { status: item.status });
    return `Больше не за тобой: ${item.title}`;
  });
}

export function setItemStatus(db: Db, actor: Actor, itemId: string, status: ItemStatus) {
  return changeItem(db, actor, itemId, async (tx, item) => {
    if (!isAssigned(item, actor.userId)) return 'Отмечать готовность может только тот, кто взял вещь';
    if (item.status === status) return 'Уже отмечено';
    await tx.item.update({ where: { id: itemId }, data: { status } });
    await audit(tx, item.eventId, actor, 'item', itemId, 'status', { status: item.status }, { status });
    return 'Отмечено';
  });
}

export function removeItem(db: Db, actor: Actor, itemId: string) {
  return changeItem(db, actor, itemId, async (tx, item) => {
    if (item.proposedById !== actor.userId && item.event.createdById !== actor.userId) {
      return 'Убрать может тот, кто добавил, или организатор';
    }
    await tx.item.delete({ where: { id: itemId } });
    await audit(tx, item.eventId, actor, 'item', itemId, 'removed', {
      title: item.title,
      status: item.status,
      assignees: confirmed(item).map((a) => a.userId),
    });
    return `Убрано: ${item.title}`;
  });
}

/** Группа стала супергруппой: у чата новый id, выезды переезжают вместе с ним. */
export async function moveChat(db: Db, fromChatId: number, toChatId: number) {
  await db.event.updateMany({
    where: { telegramChatId: fromChatId },
    data: { telegramChatId: toChatId },
  });
}

export function personName(user: { firstName: string; lastName: string | null }): string {
  return [user.firstName, user.lastName].filter(Boolean).join(' ');
}

/** Кто сам подтвердил, что берёт. Только они считаются ответственными. */
export function confirmed(item: ItemView) {
  return item.assignments.filter((a) => a.status === 'confirmed');
}

/** Кого назвали другие или AI: пока не ответил, вещь остаётся «никто не взял». */
export function proposed(item: ItemView) {
  return item.assignments.filter((a) => a.status === 'proposed');
}

export function assigneeNames(item: ItemView): string {
  return names(confirmed(item));
}

export function proposedNames(item: ItemView): string {
  return names(proposed(item));
}

function names(assignments: ItemView['assignments']): string {
  return assignments.map((a) => (a.user ? personName(a.user) : a.candidateName)).join(', ');
}

function isAssigned(item: ItemView, userId: string): boolean {
  return confirmed(item).some((a) => a.userId === userId);
}

export function sameName(a: string, b: string): boolean {
  return a.trim().toLowerCase() === b.trim().toLowerCase();
}

/** Вызывать, только когда человек сам нажал кнопку. */
export async function confirmAssignment(tx: Tx, actor: Actor, item: ItemView) {
  const confirmation = { status: 'confirmed', respondedAt: new Date() } as const;
  const { user } = await tx.assignment.upsert({
    where: { itemId_userId: { itemId: item.id, userId: actor.userId } },
    create: { itemId: item.id, userId: actor.userId, proposedById: actor.userId, ...confirmation },
    update: confirmation,
    include: { user: true },
  });
  // «Руслан» из переписки оказался этим пользователем: ждать ответа больше не от кого.
  const answered = proposed(item).filter(
    (a) => !a.userId && a.candidateName && user && sameName(a.candidateName, user.firstName),
  );
  await tx.assignment.deleteMany({ where: { id: { in: answered.map((a) => a.id) } } });
  await join(tx, item.eventId, actor.userId);
  await audit(tx, item.eventId, actor, 'item', item.id, 'taken');
}

/** Блокирует пункт на время изменения: одновременные нажатия выполняются по очереди. */
function changeItem(
  db: Db,
  actor: Actor,
  itemId: string,
  change: (tx: Tx, item: ItemView) => Promise<string>,
): Promise<string> {
  return db.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT 1 FROM items WHERE id = ${itemId}::uuid FOR UPDATE`;
    const item = await tx.item.findFirst({
      where: { id: itemId, event: { telegramChatId: actor.chatId } },
      include: itemInclude,
    });
    if (!item) return 'Этого пункта уже нет в списке';
    if (item.event.status !== 'active') return 'Этот выезд уже завершён';
    return change(tx, item);
  });
}

export async function join(tx: Tx, eventId: string, userId: string) {
  await tx.participant.upsert({
    where: { eventId_userId: { eventId, userId } },
    create: { eventId, userId },
    update: {},
  });
}

export async function audit(
  tx: Db | Tx,
  eventId: string,
  actor: Actor,
  entity: string,
  entityId: string,
  action: string,
  before?: Prisma.InputJsonValue,
  after?: Prisma.InputJsonValue,
) {
  await tx.auditLog.create({
    data: { eventId, actorId: actor.userId, entity, entityId, action, before, after },
  });
}
