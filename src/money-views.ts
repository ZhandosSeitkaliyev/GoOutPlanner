import { InlineKeyboard } from 'grammy';
import type { Ledger, LedgerExpense, PersonTransfer } from './money.js';
import type { View } from './telegram.js';
import { cut, fitLines, MAX_BUTTON_TEXT, MAX_BUTTONS } from './views.js';

// В кнопку помещается 64 байта, а нужны id выезда, человек и сумма: сжимаем uuid до 22 символов.
export const packId = (uuid: string) => Buffer.from(uuid.replaceAll('-', ''), 'hex').toString('base64url');
export const unpackId = (packed: string) =>
  Buffer.from(packed, 'base64url')
    .toString('hex')
    .replace(/^(.{8})(.{4})(.{4})(.{4})(.{12})$/, '$1-$2-$3-$4-$5');

/** Неразрывные пробелы: сумма не переносится посередине. */
export function money(amount: number): string {
  return `${String(amount).replace(/\B(?=(\d{3})+$)/g, '\u00a0')}\u00a0₸`;
}

export function expenseCard(ledger: Ledger, expense: LedgerExpense): View {
  const { sharers } = expense;
  const even = expense.amount % sharers.length === 0;
  const lines = [
    `💸 ${expense.title} — ${money(expense.amount)}`,
    `Оплата: ${expense.payer.name}`,
    `Делим на ${sharers.length}: ${sharers.map((p) => p.name).join(', ')}`,
  ];
  if (sharers.length > 1) {
    lines.push(`С каждого ${even ? '' : 'примерно '}${money(Math.round(expense.amount / sharers.length))}`);
  }
  if (ledger.finished) lines.push('', `Выезд «${ledger.title}» завершён, траты ещё считаются.`);
  lines.push('', 'Кого здесь нет, нажмите «Я скидываюсь».');

  const id = packId(expense.id);
  return {
    text: fitLines(lines),
    keyboard: new InlineKeyboard()
      .text('➕ Я скидываюсь', `m:joinx:${id}`)
      .text('👥 Кто участвует', `m:who:${id}`)
      .row()
      .text('Удалить', `m:ask:${id}`)
      .text('💰 Кто кому должен', `m:debts:${packId(ledger.eventId)}`),
  };
}

export function sharersMenu(ledger: Ledger, expense: LedgerExpense): View {
  const id = packId(expense.id);
  const inside = new Set(expense.sharers.map((p) => p.id));
  const keyboard = new InlineKeyboard();
  for (const person of ledger.people.filter((p) => p.splits).slice(0, MAX_BUTTONS)) {
    const mark = inside.has(person.id) ? '✅' : '⬜';
    keyboard.text(cut(`${mark} ${person.name}`, MAX_BUTTON_TEXT), `m:share:${id}:${person.telegramId}`).row();
  }
  keyboard.text('Готово', `m:card:${id}`);
  return {
    text: `Кто участвует: ${expense.title} — ${money(expense.amount)}\n\nСними отметку, если человек, например, не ел со всеми.`,
    keyboard,
  };
}

export function expenseRemovalQuestion(expense: LedgerExpense): View {
  const id = packId(expense.id);
  return {
    text: `Удалить трату: ${expense.title} — ${money(expense.amount)}?`,
    keyboard: new InlineKeyboard().text('Да, удалить', `m:del:${id}`).text('Нет', `m:card:${id}`),
  };
}

export function debtsView(ledger: Ledger, previous?: Ledger | null): View {
  const id = packId(ledger.eventId);
  const keyboard = new InlineKeyboard();
  const lines = [`💰 ${ledger.title}${ledger.finished ? ' (завершён)' : ''}: общие траты ${money(ledger.total)}`];

  if (ledger.expenses.length === 0) {
    lines.push('', 'Пока никто ничего не записал. Заплатил за всех — напиши: /spent 12000 бензин');
  } else {
    lines.push('');
    for (const person of ledger.people) {
      if (person.paid === 0 && person.share === 0) continue;
      lines.push(`${person.name}: оплата ${money(person.paid)}, доля ${money(person.share)}`);
    }
    if (ledger.transfers.length > 0) lines.push('', 'Осталось перевести:', ...ledger.transfers.map(transferLine));
    else lines.push('', '🎉 Все в расчёте');
    if (ledger.settlements.length > 0) lines.push('', 'Уже переведено:', ...ledger.settlements.map(transferLine));
    if (ledger.transfers.length > 0) lines.push('', 'Деньги пришли? Получатель нажимает ✅.');
  }

  for (const { from, to, amount } of ledger.transfers.slice(0, MAX_BUTTONS - 10)) {
    // Сумма не должна обрезаться на узком экране, поэтому сокращаем имена.
    const people = `${cut(from.name, 12)} → ${cut(to.name, 12)}`;
    keyboard.text(`✅ ${people}: ${money(amount)}`, `m:got:${id}:${from.telegramId}:${amount}`).row();
  }
  keyboard.text('➕ Я скидываюсь', `m:join:${id}`).text('👥 Кто скидывается', `m:people:${id}`);
  if (ledger.expenses.length > 0) keyboard.row().text('🧾 Все траты', `m:list:${id}`);
  if (previous) {
    keyboard.row().text(cut(`◀️ Не рассчитались: ${previous.title}`, MAX_BUTTON_TEXT), `m:debts:${packId(previous.eventId)}`);
  }
  return { text: fitLines(lines), keyboard };
}

export function splittersMenu(ledger: Ledger): View {
  const id = packId(ledger.eventId);
  const keyboard = new InlineKeyboard();
  for (const person of ledger.people.slice(0, MAX_BUTTONS)) {
    const mark = person.splits ? '✅' : '⬜';
    keyboard.text(cut(`${mark} ${person.name}`, MAX_BUTTON_TEXT), `m:split:${id}:${person.telegramId}`).row();
  }
  keyboard.text('➕ Я скидываюсь', `m:joinp:${id}`).text('Готово', `m:debts:${id}`);
  return {
    text: `👥 Кто скидывается на «${ledger.title}»\n\nКаждый отмечает себя, организатор — любого. Кого нет в списке, пусть нажмёт «Я скидываюсь».`,
    keyboard,
  };
}

export function expenseList(ledger: Ledger): View {
  const id = packId(ledger.eventId);
  const keyboard = new InlineKeyboard();
  const lines = [`🧾 ${ledger.title}: траты на ${money(ledger.total)}`, ''];
  lines.push(
    ...ledger.expenses.map(
      (e) => `• ${e.title} — ${money(e.amount)}, оплата: ${e.payer.name}, на ${e.sharers.length}`,
    ),
  );
  for (const expense of ledger.expenses.slice(-(MAX_BUTTONS - 30))) {
    keyboard.text(cut(`💸 ${expense.title}`, MAX_BUTTON_TEXT), `m:card:${packId(expense.id)}`).row();
  }
  if (ledger.settlements.length > 0) lines.push('', 'Уже переведено:', ...ledger.settlements.map(transferLine));
  for (const settlement of ledger.settlements.slice(-20)) {
    const people = cut(`${settlement.from.name} → ${settlement.to.name}`, MAX_BUTTON_TEXT);
    keyboard.text(`↩️ Не получено: ${people}`, `m:undo:${id}:${packId(settlement.id)}`).row();
  }
  keyboard.text('Назад', `m:debts:${id}`);
  return { text: fitLines(lines), keyboard };
}

function transferLine({ from, to, amount }: PersonTransfer): string {
  return `${from.name} → ${to.name}: ${money(amount)}`;
}
