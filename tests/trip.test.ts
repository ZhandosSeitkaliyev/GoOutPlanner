import { afterAll, beforeEach, expect, test } from 'vitest';
import { button, createGroup, db, type Person, texts } from './helpers.js';

let group: ReturnType<typeof createGroup>;
let ali: Person;
let ruslan: Person;
const chatIds: number[] = [];

beforeEach(async () => {
  group = createGroup();
  ali = group.person('Али');
  ruslan = group.person('Руслан');
  chatIds.push(group.chatId);
  await group.say(ali, '/new Астровыезд');
});
afterAll(async () => {
  await db.event.deleteMany({ where: { telegramChatId: { in: chatIds } } });
  await db.$disconnect();
});

test('путь вещи: добавили → взяли → упаковали', async () => {
  const card = await group.say(ali, '/add Плов — 8 порций');
  expect(texts(card)).toMatch(/Плов — 8 порций\n⚠️ Пока никто не взял/);

  const taken = await group.press(ruslan, button(card, 'Беру'));
  expect(texts(taken)).toMatch(/Берёт: Руслан[\s\S]*Записал за тобой: Плов/);

  const packed = await group.press(ruslan, button(taken, 'Упаковано'));
  expect(texts(packed)).toMatch(/🎒 Упаковано/);

  const item = await db.item.findFirstOrThrow({ where: { event: { telegramChatId: group.chatId } } });
  const history = await db.auditLog.findMany({ where: { entityId: item.id }, orderBy: { id: 'asc' } });
  expect(history.map((h) => h.action)).toEqual(['created', 'taken', 'status']);
});

test('/list ставит вещи без владельца первыми', async () => {
  const cards = await group.say(ali, '/add Телескоп\nТермос');
  await group.press(ali, button(cards, 'Беру'));
  expect(texts(await group.say(ruslan, '/list'))).toMatch(
    /Готово 0 из 2[\s\S]*Никто не взял:\n• Термос[\s\S]*Уже берут:\n⬜ Телескоп — Али/,
  );
});

test('взять можно прямо из списка, и список обновляется', async () => {
  await group.say(ali, '/add Термос');
  const list = await group.say(ruslan, '/list');
  const after = await group.press(ruslan, button(list, 'Беру: Термос'));
  expect(after[0]?.method).toBe('editMessageText');
  expect(texts(after)).toMatch(/⬜ Термос — Руслан/);
});

test('двое нажали «Беру» одновременно — ответственный один', async () => {
  const take = button(await group.say(ali, '/add Плов'), 'Беру');
  await Promise.all([group.press(ali, take), group.press(ruslan, take)]);
  expect(await db.assignment.count({ where: { item: { event: { telegramChatId: group.chatId } } } })).toBe(1);
});

test('«Тоже беру» добавляет второго ответственного осознанно', async () => {
  const taken = await group.press(ali, button(await group.say(ali, '/add Вода: 20 л'), 'Беру'));
  expect(texts(await group.press(ruslan, button(taken, 'Тоже беру')))).toMatch(/Берёт: Али, Руслан/);
});

test('чужую вещь отметить нельзя', async () => {
  const taken = await group.press(ali, button(await group.say(ali, '/add Плов'), 'Беру'));
  const result = await group.press(ruslan, button(taken, 'Куплено'));
  expect(texts(result)).toMatch(/⬜ Нужно[\s\S]*только тот, кто взял/);
});

test('отказ последнего ответственного возвращает вещь в «никто не взял»', async () => {
  const taken = await group.press(ali, button(await group.say(ali, '/add Плов'), 'Беру'));
  await group.press(ali, button(taken, 'Куплено'));
  expect(texts(await group.press(ali, button(taken, 'Не смогу')))).toMatch(/никто не взял\n⬜ Нужно/);
});

test('убрать вещь: посторонний не может, автор может, но с подтверждением', async () => {
  const card = await group.say(ali, '/add Плов');
  const question = await group.press(ruslan, button(card, 'Убрать'));
  const confirm = button(question, 'Да, убрать');
  expect(texts(await group.press(ruslan, confirm))).toMatch(/тот, кто добавил, или организатор/);
  expect(texts(await group.press(ali, confirm))).toMatch(/Убрано: Плов/);
  expect(texts(await group.press(ruslan, button(card, 'Беру')))).toMatch(/уже нет в списке/);
});

test('дубликаты не добавляются', async () => {
  await group.say(ali, '/add Термос');
  expect(texts(await group.say(ruslan, '/add термос'))).toBe('Уже есть в списке: термос');
});

test('/add и /new без текста задают вопрос, ответ на него срабатывает', async () => {
  const [question] = await group.say(ruslan, '/add');
  expect(question?.payload.reply_markup).toMatchObject({ force_reply: true });
  const reply = { message_id: 9, from: { id: 1 }, text: question?.payload.text } as never;
  expect(texts(await group.say(ruslan, 'Плед', { reply_to_message: reply }))).toMatch(/^Плед/);
  expect(await group.say(ruslan, 'просто болтаем')).toEqual([]);
});

test('второй активный выезд создать нельзя, после /finish — можно', async () => {
  expect(texts(await group.say(ruslan, '/new Рыбалка'))).toMatch(/Сейчас идёт «Астровыезд»/);
  const card = await group.say(ali, '/add Плов');
  await group.press(ali, button(await group.say(ali, '/finish'), 'Да'));
  expect(texts(await group.press(ruslan, button(card, 'Беру')))).toMatch(/уже завершён/);
  expect(texts(await group.say(ruslan, '/new Рыбалка'))).toMatch(/Создан выезд «Рыбалка»/);
});

test('кнопка в списке завершённого выезда не подменяет его новым', async () => {
  await group.say(ali, '/add Чай');
  const oldList = await group.say(ali, '/list');
  await group.press(ali, button(await group.say(ali, '/finish'), 'Да'));
  await group.say(ali, '/new Рыбалка');
  await group.say(ali, '/add Удочка');

  const after = await group.press(ali, button(oldList, 'Беру: Чай'));
  expect(texts(after)).toMatch(/🏁 Астровыезд — выезд завершён[\s\S]*Чай[\s\S]*Этот выезд уже завершён/);
  expect(texts(after)).not.toMatch(/Удочка/);
  expect(after[0]?.payload.reply_markup.inline_keyboard.flat()).toEqual([]);
});

test('кнопки из одной группы не действуют в другой', async () => {
  const take = button(await group.say(ali, '/add Плов'), 'Беру');
  const other = createGroup();
  expect(texts(await other.press(ruslan, take))).not.toMatch(/Плов/);
  expect(await db.assignment.count({ where: { item: { event: { telegramChatId: group.chatId } } } })).toBe(0);
});

test('после превращения в супергруппу список на месте', async () => {
  await group.say(ali, '/add Термос');
  await group.migrate(group.chatId - 1);
  chatIds.push(group.chatId);
  expect(texts(await group.say(ali, '/list'))).toMatch(/Термос/);
});

test('большой список помещается в ограничения Telegram', async () => {
  const batch = (n: number) =>
    Array.from({ length: 50 }, (_, i) => `Вещь ${n}-${i} ${'очень длинное название '.repeat(4)}`).join('\n');
  await group.say(ali, `/add ${batch(1)}`);
  const [list] = await group.say(ali, `/add ${batch(2)}`);
  expect(list?.payload.text.length).toBeLessThanOrEqual(4096);
  expect(list?.payload.text).toMatch(/…и ещё строк: \d+$/);
  const buttons = list?.payload.reply_markup.inline_keyboard.flat();
  expect(buttons.length).toBeLessThanOrEqual(100);
  expect(buttons.every((b: any) => Buffer.byteLength(b.callback_data) <= 64)).toBe(true);
});

test('анонимного админа просим назваться', async () => {
  const anonymous = { sender_chat: { id: group.chatId, type: 'supergroup', title: 'Друзья' } } as never;
  expect(texts(await group.say(ali, '/add Плов', anonymous))).toMatch(/Отключи анонимность/);
});
