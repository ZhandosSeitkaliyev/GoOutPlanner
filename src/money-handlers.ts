import type { Bot, Context } from 'grammy';
import type { Db } from './db.js';
import * as moneyRules from './money.js';
import {
  debtsView,
  expenseCard,
  expenseList,
  expenseRemovalQuestion,
  sharersMenu,
  splittersMenu,
  unpackId,
} from './money-views.js';
import { type Actor, UserError } from './planner.js';
import { parseExpense } from './split.js';
import { ask, edit, getActor, notify, send, type View } from './telegram.js';

const ASK_EXPENSE = 'Сколько и за что? Ответь на это сообщение, например: 12000 бензин';

/** Общие траты: свои команды и экраны, список вещей не трогают. */
export function registerMoney(bot: Bot, db: Db): void {
  bot.command('spent', async (ctx) => {
    if (!ctx.match.trim()) return ask(ctx, ASK_EXPENSE);
    return addExpense(ctx, ctx.match);
  });

  bot.on('message:text', async (ctx, next) => {
    const question = ctx.message.reply_to_message;
    if (question?.from?.id !== ctx.me.id || question.text !== ASK_EXPENSE) return next();
    // Ответили другой командой — это не трата.
    if (ctx.message.text.startsWith('/')) return next();
    return addExpense(ctx, ctx.message.text);
  });

  bot.command('debts', async (ctx) => {
    const { chatId } = await getActor(db, ctx);
    const event = await moneyRules.moneyEvent(db, chatId);
    const view = await showDebts(chatId, event.id);
    if (view) await send(ctx, view);
  });

  // m:действие:id траты или выезда[:человек или перевод][:сумма]
  bot.callbackQuery(/^m:([a-z]+):([\w-]{22})(?::([\w-]+))?(?::(\d+))?$/, async (ctx) => {
    const [, action = '', packed = '', extra = '', amount = ''] = ctx.match;
    const actor = await getActor(db, ctx);
    const id = unpackId(packed);
    const { notice, view } = await press(action, actor, id, extra, Number(amount));
    if (view) await edit(ctx, view.text, view.keyboard);
    return notify(ctx, notice);
  });

  async function press(
    action: string,
    actor: Actor,
    id: string,
    extra: string,
    amount: number,
  ): Promise<{ notice?: string; view?: View | null }> {
    const { chatId } = actor;
    switch (action) {
      case 'debts':
        return { view: await showDebts(chatId, id) };
      case 'join':
        return { notice: await moneyRules.joinSplit(db, actor, id), view: await showDebts(chatId, id) };
      case 'got': {
        const notice = await moneyRules.confirmTransfer(db, actor, id, Number(extra), amount);
        return { notice, view: await showDebts(chatId, id) };
      }
      case 'people':
        return { view: await showEvent(chatId, id, splittersMenu) };
      case 'joinp':
        return { notice: await moneyRules.joinSplit(db, actor, id), view: await showEvent(chatId, id, splittersMenu) };
      case 'split': {
        const notice = await moneyRules.toggleSplitter(db, actor, id, Number(extra));
        return { notice, view: await showEvent(chatId, id, splittersMenu) };
      }
      case 'list':
        return { view: await showEvent(chatId, id, expenseList) };
      case 'undo': {
        const notice = await moneyRules.undoTransfer(db, actor, id, unpackId(extra));
        return { notice, view: await showEvent(chatId, id, expenseList) };
      }
    }

    // Остальные кнопки относятся к одной трате.
    const eventId = await moneyRules.eventOfExpense(db, chatId, id);
    if (!eventId) return { notice: 'Этой траты уже нет' };
    switch (action) {
      case 'card':
        return { view: await showExpense(chatId, eventId, id) };
      case 'joinx': {
        const notice = await moneyRules.joinSplit(db, actor, eventId);
        return { notice, view: await showExpense(chatId, eventId, id) };
      }
      case 'who':
        return { view: await showExpense(chatId, eventId, id, sharersMenu) };
      case 'share': {
        const notice = await moneyRules.toggleSharer(db, actor, id, Number(extra));
        return { notice, view: await showExpense(chatId, eventId, id, sharersMenu) };
      }
      case 'ask':
        return { view: await showExpense(chatId, eventId, id, (_, expense) => expenseRemovalQuestion(expense)) };
      case 'del': {
        const notice = await moneyRules.removeExpense(db, actor, id);
        const card = await showExpense(chatId, eventId, id);
        // Удалили — карточки больше нет, показываем пересчитанный итог.
        return { notice, view: card ?? (await showDebts(chatId, eventId)) };
      }
      default:
        return {};
    }
  }

  async function showEvent(chatId: number, eventId: string, render: (ledger: moneyRules.Ledger) => View) {
    const ledger = await moneyRules.getLedger(db, chatId, eventId);
    return ledger && render(ledger);
  }

  async function showDebts(chatId: number, eventId: string) {
    const previous = await moneyRules.unsettledBefore(db, chatId, eventId);
    return showEvent(chatId, eventId, (ledger) => debtsView(ledger, previous));
  }

  async function showExpense(
    chatId: number,
    eventId: string,
    expenseId: string,
    render: (ledger: moneyRules.Ledger, expense: moneyRules.LedgerExpense) => View = expenseCard,
  ) {
    const ledger = await moneyRules.getLedger(db, chatId, eventId);
    const expense = ledger?.expenses.find((e) => e.id === expenseId);
    return ledger && expense ? render(ledger, expense) : null;
  }

  async function addExpense(ctx: Context, text: string) {
    const actor = await getActor(db, ctx);
    const parsed = parseExpense(text);
    if (parsed === 'ambiguous') {
      throw new UserError('Вижу два числа и не хочу гадать. Отметь сумму знаком ₸ или «тг»: /spent 3000тг уголь 2 мешка');
    }
    if (!parsed) throw new UserError('Не понял сумму. Напиши целым числом: /spent 12000 бензин');
    if (!parsed.title) throw new UserError('А за что? Напиши вместе с суммой: /spent 12000 бензин');
    const title = parsed.title.charAt(0).toUpperCase() + parsed.title.slice(1);
    const expense = await moneyRules.addExpense(db, actor, { ...parsed, title });
    const view = await showExpense(actor.chatId, expense.eventId, expense.id);
    if (view) await send(ctx, view);
  }
}
