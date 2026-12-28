import { afterAll, beforeEach, expect, test } from 'vitest';
import { getLedger } from '../src/money.js';
import { packId, unpackId } from '../src/money-views.js';
import { button, createGroup, db, type Person, texts } from './helpers.js';

let group: ReturnType<typeof createGroup>;
let ali: Person;
let daniyar: Person;
let ruslan: Person;
let timur: Person;
const chatIds: number[] = [];

beforeEach(async () => {
  group = createGroup();
  [ali, daniyar, ruslan, timur] = ['Али', 'Данияр', 'Руслан', 'Тимур'].map(group.person) as [Person, Person, Person, Person];
  chatIds.push(group.chatId);
  await group.say(ali, '/new Астровыезд');
});
afterAll(async () => {
  await db.event.deleteMany({ where: { telegramChatId: { in: chatIds } } });
  await db.$disconnect();
});

/** Али заплатил 12 000, Данияр 8 000, Руслан и Тимур присоединились позже. */
async function trip() {
  const fuel = await group.say(ali, '/spent 12000 бензин');
  await group.say(daniyar, '/spent продукты 8 000 ₸');
  for (const person of [ruslan, timur]) await group.press(person, button(fuel, 'Я скидываюсь'));
  return fuel;
}
const ledger = async () => {
  const event = await db.event.findFirstOrThrow({ where: { telegramChatId: group.chatId }, orderBy: { createdAt: 'desc' } });
  return (await getLedger(db, group.chatId, event.id))!;
};

test('пример на четверых: присоединившиеся позже делят и прежние траты', async () => {
  await trip();
  const debts = texts(await group.say(timur, '/debts'));
  expect(debts).toMatch(/общие траты 20 000 ₸/);
  expect(debts).toMatch(/Али: оплата 12 000 ₸, доля 5 000 ₸/);
  expect(debts).toMatch(/Руслан: оплата 0 ₸, доля 5 000 ₸/);
  const { transfers, people } = await ledger();
  expect(transfers).toHaveLength(3);
  expect(people.reduce((sum, p) => sum + p.balance, 0)).toBe(0);
});

test('карточка траты показывает, кто платил и на кого делим', async () => {
  const fuel = await group.say(ali, '/spent 10000 бензин');
  expect(texts(fuel)).toMatch(/💸 Бензин — 10 000 ₸\nОплата: Али\nДелим на 1: Али/);
  await group.press(ruslan, button(fuel, 'Я скидываюсь'));
  const joined = await group.press(timur, button(fuel, 'Я скидываюсь'));
  expect(texts(joined)).toMatch(/Делим на 3: Али, Руслан, Тимур\nС каждого примерно 3 333 ₸[\s\S]*Теперь ты в расчёте/);
  expect(texts(await group.press(timur, button(fuel, 'Я скидываюсь')))).toMatch(/Ты уже в расчёте/);
});

test('из одной траты можно исключить: Тимур не ел со всеми', async () => {
  await trip();
  const list = await group.press(ali, button(await group.say(ali, '/debts'), 'Все траты'));
  const card = await group.press(ali, button(list, 'Продукты'));
  const menu = await group.press(daniyar, button(card, 'Кто участвует'));
  const changed = await group.press(daniyar, button(menu, 'Тимур'));
  expect(texts(changed)).toMatch(/Тимур: не участвует/);
  expect(button(changed, '⬜ Тимур')).toBeTruthy();

  const timursShare = async () => (await ledger()).people.find((p) => p.name === 'Тимур')?.share;
  expect(await timursShare()).toBe(3000);
  await group.press(daniyar, button(changed, 'Тимур'));
  expect(await timursShare()).toBe(5000);
});

test('чужую трату менять и удалять нельзя, автору и организатору — можно', async () => {
  await group.say(ruslan, '/add Чай');
  const food = await group.say(daniyar, '/spent 8000 продукты');
  const menu = await group.press(ruslan, button(food, 'Кто участвует'));
  expect(texts(await group.press(ruslan, button(menu, 'Руслан')))).toMatch(/тот, кто заплатил, или организатор/);
  const confirm = button(await group.press(ruslan, button(food, 'Удалить')), 'Да, удалить');
  expect(texts(await group.press(ruslan, confirm))).toMatch(/тот, кто заплатил, или организатор/);
  expect((await ledger()).total).toBe(8000);

  expect(texts(await group.press(ali, confirm))).toMatch(/Пока никто ничего не записал[\s\S]*Трата удалена/);
  expect(texts(await group.press(daniyar, confirm))).toMatch(/Этой траты уже нет/);
});

test('перевод подтверждает только получатель, дважды он не засчитывается', async () => {
  await group.say(ali, '/spent 10000 бензин');
  await group.say(ruslan, '/add Чай');
  const debts = await group.say(ruslan, '/debts');
  const got = button(debts, 'Руслан → Али');
  expect(texts(await group.press(ruslan, got))).toMatch(/Осталось перевести[\s\S]*только получатель: Али/);

  await Promise.all([group.press(ali, got), group.press(ali, got)]);
  expect((await ledger()).settlements).toHaveLength(1);
  const after = await group.say(ali, '/debts');
  expect(texts(after)).toMatch(/🎉 Все в расчёте\n\nУже переведено:\nРуслан → Али: 5 000 ₸/);
});

test('отметку о переводе получатель может снять', async () => {
  await group.say(ali, '/spent 10000 бензин');
  await group.say(ruslan, '/add Чай');
  const paid = await group.press(ali, button(await group.say(ali, '/debts'), '✅ Руслан → Али'));
  const undo = button(await group.press(ali, button(paid, 'Все траты')), 'Не получено');
  expect(texts(await group.press(ruslan, undo))).toMatch(/может только получатель/);
  expect(texts(await group.press(ali, undo))).toMatch(/Отметка снята/);
  expect((await ledger()).transfers).toMatchObject([{ amount: 5000 }]);
});

test('кнопка из старого расчёта не засчитывает неверную сумму', async () => {
  await group.say(ali, '/spent 10000 бензин');
  await group.say(ruslan, '/add Чай');
  const old = button(await group.say(ali, '/debts'), '✅ Руслан → Али');
  await group.say(ali, '/spent 2000 вода');
  expect(texts(await group.press(ali, old))).toMatch(/Руслан → Али: 6 000 ₸[\s\S]*Расчёт изменился/);
  expect((await ledger()).settlements).toEqual([]);
});

test('кто не скидывается: за себя решает каждый, за других — организатор', async () => {
  await trip();
  const menu = await group.press(ali, button(await group.say(ali, '/debts'), 'Кто скидывается'));
  expect(texts(await group.press(ruslan, button(menu, 'Тимур')))).toMatch(/только организатор/);
  expect(texts(await group.press(ali, button(menu, 'Тимур')))).toMatch(/Тимур: не скидывается/);
  expect((await ledger()).people.map((p) => [p.name, p.share])).toEqual([
    ['Али', 6667], ['Данияр', 6667], ['Руслан', 6666], ['Тимур', 0],
  ]);
  await group.press(timur, button(menu, 'Тимур'));
  expect((await ledger()).people.every((p) => p.share === 5000)).toBe(true);
});

test('никто не участвует — трата остаётся на том, кто заплатил', async () => {
  const card = await group.say(ali, '/spent 5000 штраф');
  await group.press(ali, button(await group.press(ali, button(card, 'Кто участвует')), 'Али'));
  expect((await ledger()).people).toMatchObject([{ paid: 5000, share: 5000, balance: 0 }]);
});

test('после /finish траты и расчёт работают, после нового /new старые долги видны', async () => {
  await group.say(ali, '/spent 10000 бензин');
  await group.say(ruslan, '/add Чай');
  const finished = await group.press(ali, button(await group.say(ali, '/finish'), 'Да'));
  expect(texts(finished)).toMatch(/Рассчитаться за общие траты: \/debts/);
  expect(texts(await group.say(ruslan, '/spent 4000 мойка'))).toMatch(/завершён, траты ещё считаются/);
  expect(texts(await group.say(ali, '/debts'))).toMatch(/Астровыезд \(завершён\)[\s\S]*Руслан → Али: 3 000 ₸/);

  await group.say(ali, '/new Рыбалка');
  const current = await group.say(ali, '/debts');
  expect(texts(current)).toMatch(/Рыбалка: общие траты 0 ₸/);
  expect(texts(await group.press(ali, button(current, 'Не рассчитались: Астровыезд')))).toMatch(/Руслан → Али: 3 000 ₸/);
});

test('траты не меняют список вещей, список — траты', async () => {
  await group.say(ali, '/add Чай');
  const before = texts(await group.say(ali, '/list'));
  await trip();
  expect(texts(await group.say(ali, '/list'))).toBe(before);
});

test('/spent без текста спрашивает; непонятное не записывает', async () => {
  const [question] = await group.say(ali, '/spent');
  expect(question?.payload.reply_markup).toMatchObject({ force_reply: true });
  const reply = { reply_to_message: { message_id: 9, from: { id: 1 }, text: question?.payload.text } as never };
  expect(texts(await group.say(ali, '3000 дрова', reply))).toMatch(/Дрова — 3 000 ₸/);
  expect(texts(await group.say(ali, '/spent бензин'))).toMatch(/Не понял сумму/);
  expect(texts(await group.say(ali, '/spent 5000'))).toMatch(/А за что\?/);
  expect(texts(await group.say(ali, '/spent 2 мешка угля 3000'))).toMatch(/два числа/);
  expect((await ledger()).total).toBe(3000);
});

test('без выезда — подсказка; кнопки из другой группы не действуют', async () => {
  const card = await trip();
  const other = createGroup();
  expect(texts(await other.say(ali, '/spent 5000 бензин'))).toMatch(/Сначала создай его: \/new/);
  expect(texts(await other.say(ali, '/debts'))).toMatch(/Сначала создай его/);
  for (const label of ['Я скидываюсь', 'Кто кому должен', 'Удалить']) {
    expect(texts(await other.press(ali, button(card, label)))).not.toMatch(/Бензин|Астровыезд/);
  }
  await other.press(ali, `m:del:${button(card, 'Удалить').split(':')[2]}`);
  expect((await ledger()).total).toBe(20_000);
});

test('тёзки различаются', async () => {
  await group.say(ruslan, '/spent 6000 бензин');
  await group.say(group.person('Руслан'), '/add Чай');
  expect((await ledger()).people.map((p) => p.name)).toEqual(['Али', 'Руслан (1)', 'Руслан (2)']);
});

test('большая компания и много трат помещаются в Telegram', async () => {
  const card = await group.say(ali, `/spent 99999999 ${'очень длинное описание '.repeat(8)}`);
  const people = Array.from({ length: 24 }, (_, i) => group.person(`Константин-${i} Длиннофамильный`));
  for (const person of people) await group.press(person, button(card, 'Я скидываюсь'));
  for (let i = 0; i < 40; i++) await group.say(ali, `/spent 1000 ${i} ${'очень длинное описание '.repeat(8)}`.replace(`${i} `, `трата${i} `));
  const debts = await group.say(ali, '/debts');
  await group.press(ali, button(debts, 'Все траты'));
  await group.press(ali, button(debts, 'Кто скидывается'));
  await group.press(ali, button(card, 'Кто участвует'));
}, 30_000);

test('id сжимается в кнопку и восстанавливается', () => {
  const id = '0199a7c2-0f3e-7b11-8a55-00ff10203040';
  expect(packId(id)).toHaveLength(22);
  expect(unpackId(packId(id))).toBe(id);
});
