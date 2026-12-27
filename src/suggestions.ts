import { randomUUID } from 'node:crypto';
import type { Db } from './db.js';
import { Prisma } from './generated/prisma/client.js';
import type { ParseResult } from './llm.js';
import {
  type Actor,
  audit,
  confirmAssignment,
  confirmed,
  type ItemView,
  itemInclude,
  join,
  personName,
  proposed,
  sameName,
  type Tx,
  UserError,
} from './planner.js';

const suggestionInclude = {
  assignee: true,
  item: { include: itemInclude },
} satisfies Prisma.AiSuggestionInclude;

export type Suggestion = Prisma.AiSuggestionGetPayload<{ include: typeof suggestionInclude }>;

export interface Source {
  text: string;
  messageId?: number;
  /** Автор сообщения: к нему относится «я возьму». */
  author?: { userId?: string; name: string };
}

const MAX_SOURCE = 1000;
const key = (title: string) => title.toLowerCase();

/** Сохраняет разбор как предложения. Список вещей здесь не меняется. */
export async function saveSuggestions(
  db: Db,
  actor: Actor,
  eventId: string,
  { model, mentions }: ParseResult,
  source: Source,
): Promise<{ batchId: string; saved: number; known: string[] }> {
  return db.$transaction(async (tx) => {
    const event = await tx.event.findFirst({
      where: { id: eventId, telegramChatId: actor.chatId, status: 'active' },
      include: { participants: { include: { user: true } }, items: { include: itemInclude } },
    });
    if (!event) throw new UserError('Пока я разбирал сообщение, выезд завершили.');

    const items = new Map(event.items.map((item) => [key(item.title), item]));
    const people = event.participants.map((p) => p.user);
    const batchId = randomUUID();
    const known: string[] = [];
    const seen = new Set<string>();
    const rows: Prisma.AiSuggestionCreateManyInput[] = [];

    for (const { title, quantity, unit, who, person } of mentions) {
      if (seen.has(key(title))) continue;
      seen.add(key(title));

      const assignee = who === 'self' ? source.author : who === 'other' ? findPerson(people, person) : undefined;
      const item = items.get(key(title));
      if (item && !(assignee && isNewCandidate(item, assignee))) {
        known.push(item.title);
        continue;
      }
      rows.push({
        batchId,
        eventId,
        title: item?.title ?? title,
        quantity,
        unit,
        assigneeId: assignee?.userId,
        candidateName: assignee && !assignee.userId ? assignee.name : undefined,
        itemId: item?.id,
        sourceText: source.text.slice(0, MAX_SOURCE),
        sourceMessageId: source.messageId,
        requestedById: actor.userId,
        model,
        // Порядок как в сообщении: одинаковое время его бы не сохранило.
        createdAt: new Date(Date.now() + rows.length),
      });
    }
    await tx.aiSuggestion.createMany({ data: rows });
    return { batchId, saved: rows.length, known };
  });
}

export function getBatch(db: Db, chatId: number, batchId: string): Promise<Suggestion[]> {
  return db.aiSuggestion.findMany({
    where: { batchId, event: { telegramChatId: chatId } },
    include: suggestionInclude,
    orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
  });
}

export function getSuggestion(db: Db, chatId: number, id: string): Promise<Suggestion | null> {
  return db.aiSuggestion.findFirst({
    where: { id, event: { telegramChatId: chatId } },
    include: suggestionInclude,
  });
}

/** Решение человека по одному предложению (id) или сразу по всем из сообщения (batchId). */
export function decide(
  db: Db,
  actor: Actor,
  target: { id: string } | { batchId: string },
  decision: 'apply' | 'dismiss',
): Promise<string> {
  return db.$transaction(
    async (tx) => {
      const found = await tx.aiSuggestion.findFirst({
        where: { ...target, event: { telegramChatId: actor.chatId } },
        include: { event: true },
      });
      if (!found) return 'Этого предложения уже нет';
      if (found.event.status !== 'active') return 'Этот выезд уже завершён';

      // Блокировка выезда: одновременные нажатия и /add идут по очереди, без дубликатов.
      await tx.$executeRaw`SELECT 1 FROM events WHERE id = ${found.eventId}::uuid FOR UPDATE`;
      const pending = await tx.aiSuggestion.findMany({
        where: { ...target, state: 'shown' },
        orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
      });
      if (pending.length === 0) return 'Уже решено';

      if (decision === 'apply') {
        await join(tx, found.eventId, actor.userId);
        for (const suggestion of pending) await apply(tx, actor, suggestion);
      } else {
        await tx.aiSuggestion.updateMany({
          where: { id: { in: pending.map((s) => s.id) } },
          data: { state: 'dismissed', decidedAt: new Date() },
        });
      }
      return decision === 'apply' ? 'Добавлено' : 'Хорошо, не добавляю';
    },
    { timeout: 15_000 },
  );
}

async function apply(tx: Tx, actor: Actor, suggestion: Prisma.AiSuggestionGetPayload<object>) {
  const { eventId, title, quantity, unit, sourceText, sourceMessageId } = suggestion;
  const items = await tx.item.findMany({ where: { eventId }, include: itemInclude });
  // Пока думали, такую вещь могли добавить через /add.
  let item = items.find((i) => i.id === suggestion.itemId) ?? items.find((i) => key(i.title) === key(title));

  if (!item) {
    item = await tx.item.create({
      data: {
        eventId, title, quantity, unit, sourceText, sourceMessageId,
        source: 'chat',
        proposedById: actor.userId,
      },
      include: itemInclude,
    });
    await audit(tx, eventId, actor, 'item', item.id, 'created', undefined, {
      title,
      quantity: quantity?.toNumber(),
      unit,
      suggestionId: suggestion.id,
    });
  }
  await propose(tx, actor, item, suggestion);
  await tx.aiSuggestion.update({
    where: { id: suggestion.id },
    data: { state: 'applied', itemId: item.id, decidedAt: new Date() },
  });
}

/** Свою вещь человек подтверждает этим же нажатием, чужая ждёт ответа того, кого назвали. */
async function propose(
  tx: Tx,
  actor: Actor,
  item: ItemView,
  { assigneeId, candidateName }: { assigneeId: string | null; candidateName: string | null },
) {
  if (confirmed(item).length > 0) return;
  if (assigneeId === actor.userId) return confirmAssignment(tx, actor, item);

  if (assigneeId) {
    await tx.assignment.upsert({
      where: { itemId_userId: { itemId: item.id, userId: assigneeId } },
      create: { itemId: item.id, userId: assigneeId, proposedById: actor.userId },
      update: { status: 'proposed', respondedAt: null, proposedById: actor.userId },
    });
  } else if (candidateName && isNewCandidate(item, { name: candidateName })) {
    await tx.assignment.create({
      data: { itemId: item.id, candidateName, proposedById: actor.userId },
    });
  } else {
    return;
  }
  await audit(tx, item.eventId, actor, 'item', item.id, 'assignee_proposed', undefined, {
    assigneeId,
    candidateName,
  });
}

function isNewCandidate(item: ItemView, person: { userId?: string; name: string }): boolean {
  if (confirmed(item).length > 0) return false;
  return !proposed(item).some((a) =>
    person.userId ? a.userId === person.userId : a.candidateName && sameName(a.candidateName, person.name),
  );
}

/** Имя из сообщения → участник, но только если совпадение единственное: двух Русланов не угадываем. */
function findPerson(
  people: { id: string; firstName: string; lastName: string | null }[],
  name: string | null,
): { userId?: string; name: string } | undefined {
  if (!name) return undefined;
  const matches = people.filter((p) => sameName(p.firstName, name) || sameName(personName(p), name));
  return matches.length === 1 && matches[0] ? { userId: matches[0].id, name } : { name };
}
