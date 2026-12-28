import type { Db } from './db.js';
import type { Prisma } from './generated/prisma/client.js';
import { type Actor, activeEvent, audit, join, personName, type Tx, UserError } from './planner.js';
import { MAX_TITLE } from './parse.js';
import { minTransfers, splitEvenly } from './split.js';

const eventInclude = {
  participants: { include: { user: true }, orderBy: [{ joinedAt: 'asc' }, { userId: 'asc' }] },
  expenses: { include: { exclusions: true }, orderBy: [{ createdAt: 'asc' }, { id: 'asc' }] },
  settlements: { orderBy: [{ createdAt: 'asc' }, { id: 'asc' }] },
} satisfies Prisma.EventInclude;

type EventMoney = Prisma.EventGetPayload<{ include: typeof eventInclude }>;

export interface Person {
  id: string;
  telegramId: number;
  name: string;
  /** Скидывается ли на общие траты. */
  splits: boolean;
  paid: number;
  share: number;
  /** Плюс — ему должны, минус — должен он. С учётом подтверждённых переводов. */
  balance: number;
}

export interface LedgerExpense {
  id: string;
  title: string;
  amount: number;
  payer: Person;
  sharers: Person[];
}

export interface PersonTransfer {
  from: Person;
  to: Person;
  amount: number;
}

/** Все деньги одного выезда: посчитано заново из трат и переводов, итоги нигде не хранятся. */
export interface Ledger {
  eventId: string;
  title: string;
  finished: boolean;
  total: number;
  people: Person[];
  expenses: LedgerExpense[];
  settlements: (PersonTransfer & { id: string })[];
  transfers: PersonTransfer[];
}

/** Рассчитываются часто уже дома, поэтому без активного выезда берём последний завершённый. */
export async function moneyEvent(db: Db, chatId: number) {
  const event =
    (await activeEvent(db, chatId)) ??
    (await db.event.findFirst({ where: { telegramChatId: chatId }, orderBy: { createdAt: 'desc' } }));
  if (!event) throw new UserError('Траты считаются по выезду. Сначала создай его: /new Название');
  return event;
}

export async function hasExpenses(db: Db, eventId: string): Promise<boolean> {
  return (await db.expense.count({ where: { eventId } })) > 0;
}

/** Другой выезд этого чата, где ещё не рассчитались: чтобы долги не потерялись после /new. */
export async function unsettledBefore(db: Db, chatId: number, eventId: string): Promise<Ledger | null> {
  const previous = await db.event.findFirst({
    where: { telegramChatId: chatId, id: { not: eventId }, expenses: { some: {} } },
    orderBy: { createdAt: 'desc' },
    include: eventInclude,
  });
  const ledger = previous && buildLedger(previous);
  return ledger && ledger.transfers.length > 0 ? ledger : null;
}

export async function getLedger(db: Db | Tx, chatId: number, eventId: string): Promise<Ledger | null> {
  const event = await db.event.findFirst({
    where: { id: eventId, telegramChatId: chatId },
    include: eventInclude,
  });
  return event && buildLedger(event);
}

export async function eventOfExpense(db: Db, chatId: number, expenseId: string): Promise<string | null> {
  const expense = await db.expense.findFirst({
    where: { id: expenseId, event: { telegramChatId: chatId } },
    select: { eventId: true },
  });
  return expense?.eventId ?? null;
}

function buildLedger(event: EventMoney): Ledger {
  const names = uniqueNames(event.participants.map((p) => p.user));
  const people = event.participants.map(
    ({ user, splitsCosts }): Person => ({
      id: user.id,
      telegramId: Number(user.telegramId),
      name: names.get(user.id)!,
      splits: splitsCosts,
      paid: 0,
      share: 0,
      balance: 0,
    }),
  );
  // Кто платил или переводил, всегда участник выезда (join), поэтому находится.
  const byId = new Map(people.map((person) => [person.id, person]));

  const expenses = event.expenses.map(({ id, title, amount, payerId, exclusions }): LedgerExpense => {
    const payer = byId.get(payerId)!;
    const excluded = new Set(exclusions.map((e) => e.userId));
    const chosen = people.filter((person) => person.splits && !excluded.has(person.id));
    // Делить не на кого — трата остаётся на том, кто заплатил.
    const sharers = chosen.length > 0 ? chosen : [payer];
    payer.paid += amount;
    for (const [personId, share] of splitEvenly(amount, sharers.map((p) => p.id))) {
      byId.get(personId)!.share += share;
    }
    return { id, title, amount, payer, sharers };
  });

  for (const person of people) person.balance = person.paid - person.share;
  const settlements = event.settlements.map(({ id, fromId, toId, amount }) => {
    const [from, to] = [byId.get(fromId)!, byId.get(toId)!];
    from.balance += amount;
    to.balance -= amount;
    return { id, from, to, amount };
  });

  return {
    eventId: event.id,
    title: event.title,
    finished: event.status === 'archived',
    total: expenses.reduce((sum, expense) => sum + expense.amount, 0),
    people,
    expenses,
    settlements,
    transfers: minTransfers(new Map(people.map((p) => [p.id, p.balance]))).map(({ from, to, amount }) => ({
      from: byId.get(from)!,
      to: byId.get(to)!,
      amount,
    })),
  };
}

/** С деньгами путать людей нельзя: тёзкам добавляем ник или номер. */
function uniqueNames(
  users: { id: string; firstName: string; lastName: string | null; username: string | null }[],
): Map<string, string> {
  const result = new Map<string, string>();
  for (const user of users) {
    const name = personName(user);
    const twins = users.filter((other) => personName(other) === name);
    const mark = user.username ?? String(twins.indexOf(user) + 1);
    result.set(user.id, twins.length > 1 ? `${name} (${mark})` : name);
  }
  return result;
}

export async function addExpense(db: Db, actor: Actor, { title, amount }: { title: string; amount: number }) {
  if (title.length > MAX_TITLE) throw new UserError(`Описание длиннее ${MAX_TITLE} символов, сократи его.`);
  const event = await moneyEvent(db, actor.chatId);
  return db.$transaction(async (tx) => {
    await lockEvent(tx, event.id);
    await join(tx, event.id, actor.userId);
    const expense = await tx.expense.create({
      data: { eventId: event.id, payerId: actor.userId, title, amount },
    });
    await audit(tx, event.id, actor, 'expense', expense.id, 'created', undefined, { title, amount });
    return expense;
  });
}

export function removeExpense(db: Db, actor: Actor, expenseId: string): Promise<string> {
  return changeExpense(db, actor, expenseId, async (tx, expense) => {
    const { title, amount, payerId } = expense;
    await tx.expense.delete({ where: { id: expenseId } });
    await audit(tx, expense.eventId, actor, 'expense', expenseId, 'removed', { title, amount, payerId });
    return 'Трата удалена';
  });
}

/** Включает или исключает человека из одной траты. */
export function toggleSharer(db: Db, actor: Actor, expenseId: string, telegramId: number): Promise<string> {
  return changeExpense(db, actor, expenseId, async (tx, expense) => {
    const user = await tx.user.findFirst({
      where: { telegramId, participations: { some: { eventId: expense.eventId } } },
    });
    if (!user) return 'Этого человека нет в выезде';
    const { count } = await tx.expenseExclusion.deleteMany({ where: { expenseId, userId: user.id } });
    if (count === 0) await tx.expenseExclusion.create({ data: { expenseId, userId: user.id } });
    const action = count === 0 ? 'sharer_excluded' : 'sharer_included';
    await audit(tx, expense.eventId, actor, 'expense', expenseId, action, undefined, { userId: user.id });
    return count === 0 ? `${personName(user)}: не участвует` : `${personName(user)}: участвует`;
  });
}

/** Каждый решает за себя, организатор — за любого. */
export function toggleSplitter(db: Db, actor: Actor, eventId: string, telegramId: number): Promise<string> {
  return changeEvent(db, actor, eventId, async (tx, event) => {
    const participant = await tx.participant.findFirst({
      where: { eventId, user: { telegramId } },
      include: { user: true },
    });
    if (!participant) return 'Этого человека нет в выезде';
    if (participant.userId !== actor.userId && event.createdById !== actor.userId) {
      return 'За другого может решить только организатор';
    }
    await setSplits(tx, actor, eventId, participant.userId, !participant.splitsCosts);
    return `${personName(participant.user)}: ${participant.splitsCosts ? 'не скидывается' : 'скидывается'}`;
  });
}

export function joinSplit(db: Db, actor: Actor, eventId: string): Promise<string> {
  return changeEvent(db, actor, eventId, async (tx) => {
    const where = { eventId_userId: { eventId, userId: actor.userId } };
    const participant = await tx.participant.findUnique({ where });
    if (participant?.splitsCosts) return 'Ты уже в расчёте';
    await join(tx, eventId, actor.userId);
    await setSplits(tx, actor, eventId, actor.userId, true);
    return 'Теперь ты в расчёте';
  });
}

/** Перевод засчитывается, только когда получатель сам подтвердил, что деньги у него. */
export function confirmTransfer(
  db: Db,
  actor: Actor,
  eventId: string,
  fromTelegramId: number,
  amount: number,
): Promise<string> {
  return changeEvent(db, actor, eventId, async (tx) => {
    const ledger = await getLedger(tx, actor.chatId, eventId);
    const fromHim = ledger?.transfers.filter((t) => t.from.telegramId === fromTelegramId && t.amount === amount);
    if (!fromHim?.length) return 'Расчёт изменился, посмотри обновлённый';
    const transfer = fromHim.find((t) => t.to.id === actor.userId);
    if (!transfer) return `Подтвердить может только получатель: ${fromHim[0]!.to.name}`;
    const settlement = await tx.settlement.create({
      data: { eventId, fromId: transfer.from.id, toId: actor.userId, amount },
    });
    await audit(tx, eventId, actor, 'settlement', settlement.id, 'created', undefined, {
      fromId: transfer.from.id,
      amount,
    });
    return 'Записал: деньги получены';
  });
}

export function undoTransfer(db: Db, actor: Actor, eventId: string, settlementId: string): Promise<string> {
  return changeEvent(db, actor, eventId, async (tx) => {
    const settlement = await tx.settlement.findFirst({ where: { id: settlementId, eventId } });
    if (!settlement) return 'Эта отметка уже снята';
    if (settlement.toId !== actor.userId) return 'Снять отметку может только получатель';
    await tx.settlement.delete({ where: { id: settlementId } });
    const { fromId, amount } = settlement;
    await audit(tx, eventId, actor, 'settlement', settlementId, 'removed', { fromId, amount });
    return 'Отметка снята';
  });
}

async function setSplits(tx: Tx, actor: Actor, eventId: string, userId: string, splitsCosts: boolean) {
  await tx.participant.update({ where: { eventId_userId: { eventId, userId } }, data: { splitsCosts } });
  await audit(tx, eventId, actor, 'participant', userId, 'splits_costs', undefined, { splitsCosts });
}

/** Менять трату может тот, кто заплатил, или организатор. */
function changeExpense(
  db: Db,
  actor: Actor,
  expenseId: string,
  change: (tx: Tx, expense: Prisma.ExpenseGetPayload<object>) => Promise<string>,
): Promise<string> {
  return db.$transaction(async (tx) => {
    const where = { id: expenseId, event: { telegramChatId: actor.chatId } };
    const found = await tx.expense.findFirst({ where, include: { event: true } });
    if (!found) return 'Этой траты уже нет';
    if (found.payerId !== actor.userId && found.event.createdById !== actor.userId) {
      return 'Менять трату может тот, кто заплатил, или организатор';
    }
    await lockEvent(tx, found.eventId);
    // Пока ждали очереди, трату могли удалить.
    const expense = await tx.expense.findUnique({ where: { id: expenseId } });
    return expense ? change(tx, expense) : 'Этой траты уже нет';
  });
}

function changeEvent(
  db: Db,
  actor: Actor,
  eventId: string,
  change: (tx: Tx, event: { createdById: string }) => Promise<string>,
): Promise<string> {
  return db.$transaction(async (tx) => {
    await lockEvent(tx, eventId);
    const event = await tx.event.findFirst({ where: { id: eventId, telegramChatId: actor.chatId } });
    return event ? change(tx, event) : 'Этого выезда уже нет';
  });
}

/** Все изменения денег одного выезда идут по очереди: два нажатия не засчитают перевод дважды. */
async function lockEvent(tx: Tx, eventId: string) {
  await tx.$executeRaw`SELECT 1 FROM events WHERE id = ${eventId}::uuid FOR UPDATE`;
}
