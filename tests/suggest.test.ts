import { afterAll, beforeEach, expect, test } from 'vitest';
import { LlmError } from '../src/llm.js';
import { forgetOldUsage, PARSES_PER_DAY, reserveParse } from '../src/usage.js';
import { button, createGroup, db, type Person, texts } from './helpers.js';

let group: ReturnType<typeof createGroup>;
let ali: Person;
let ruslan: Person;
const chatIds: number[] = [];
const items = () =>
  db.item.findMany({ where: { event: { telegramChatId: group.chatId } }, include: { assignments: true } });

beforeEach(async () => {
  group = createGroup();
  ali = group.person('Али');
  ruslan = group.person('Руслан');
  chatIds.push(group.chatId);
  await group.say(ali, '/new Астровыезд');
});
afterAll(async () => {
  await db.event.deleteMany({ where: { telegramChatId: { in: chatIds } } });
  await db.aiUsage.deleteMany({ where: { chatId: { in: chatIds } } });
  await db.$disconnect();
});

test('AI только предлагает: до нажатия список пуст', async () => {
  group.ai.answer = [{ title: 'Телескоп', who: 'self' }, { title: 'Термос' }];
  const answer = await group.parse(ali, ruslan, 'я возьму телескоп, и нужен термос');
  expect(group.ai.asked).toEqual(['я возьму телескоп, и нужен термос']);
  expect(answer.map((m) => m.method)).toEqual(['sendMessage', 'editMessageText']);
  expect(texts(answer)).toMatch(/• Телескоп — берёт Руслан\?\n• Термос\n/);
  expect(await items()).toEqual([]);
});

test('автор сам нажал «добавить» — вещь за ним', async () => {
  group.ai.answer = [{ title: 'Телескоп', who: 'self' }];
  const answer = await group.parse(ali, ruslan, 'я возьму телескоп');
  expect(texts(await group.press(ruslan, button(answer, '✅ Телескоп')))).toMatch(/✅ Телескоп — берёт Руслан/);
  expect(await items()).toMatchObject([
    { source: 'chat', sourceText: 'я возьму телескоп', assignments: [{ status: 'confirmed' }] },
  ]);
});

test('добавил другой — вещь ничья, пока названный сам не нажмёт «Беру»', async () => {
  group.ai.answer = [{ title: 'Телескоп', who: 'self' }];
  const answer = await group.parse(ali, ruslan, 'я возьму телескоп');
  const added = await group.press(ali, button(answer, '✅ Телескоп'));
  expect(texts(added)).toMatch(/Телескоп — ❓ ждём ответа: Руслан/);
  expect(texts(await group.say(ali, '/list'))).toMatch(/Никто не взял:\n• Телескоп — ❓ ждём ответа: Руслан/);
  expect(texts(await group.press(ruslan, button(added, 'Беру: Телескоп')))).toMatch(/✅ Телескоп — берёт Руслан/);
});

test('«Руслан возьмёт» от Али: Руслан бот не известен, потом сам подтверждает', async () => {
  group.ai.answer = [{ title: 'Плов', quantity: 8, unit: 'порций', who: 'other', person: 'Руслан' }];
  const added = await group.press(ali, button(await group.parse(ali, ali, 'Руслан сделает плов на 8'), '✅ Плов'));
  expect(await items()).toMatchObject([{ assignments: [{ status: 'proposed', userId: null, candidateName: 'Руслан' }] }]);
  await group.press(ruslan, button(added, 'Беру: Плов'));
  const [plov] = await items();
  expect(plov?.assignments).toMatchObject([{ status: 'confirmed', candidateName: null }]);
});

test('известного участника находим по имени, и он может отказаться', async () => {
  await group.say(ruslan, '/add Термос');
  group.ai.answer = [{ title: 'Плов', who: 'other', person: 'руслан' }];
  await group.press(ali, button(await group.parse(ali, ali, 'плов с Руслана'), '✅ Плов'));
  const list = await group.say(ali, '/list');
  const plov = (await items()).find((i) => i.title === 'Плов');
  expect(plov?.assignments).toMatchObject([{ status: 'proposed', candidateName: null }]);
  expect(texts(list)).toMatch(/ждём ответа: Руслан/);
  expect(texts(await group.press(ruslan, `c:drop:${plov?.id}`))).toMatch(/никто не взял\n⬜/);
});

test('два Руслана — не угадываем, оставляем имя', async () => {
  await group.say(ruslan, '/add Термос');
  await group.say(group.person('Руслан'), '/add Плед');
  group.ai.answer = [{ title: 'Плов', who: 'other', person: 'Руслан' }];
  await group.press(ali, button(await group.parse(ali, ali, 'плов с Руслана'), '✅ Плов'));
  expect((await items()).find((i) => i.title === 'Плов')?.assignments).toMatchObject([{ userId: null }]);
});

test('вещь уже в списке: предлагаем только нового ответственного, дубликата нет', async () => {
  await group.say(ali, '/add Плов\nСоль');
  group.ai.answer = [{ title: 'плов', who: 'self' }, { title: 'Соль' }];
  const answer = await group.parse(ali, ruslan, 'я сделаю плов, соль тоже нужна');
  expect(texts(answer)).toMatch(/• Плов \(уже в списке\) — берёт Руслан\?[\s\S]*Уже в списке: Соль/);
  await group.press(ruslan, button(answer, '✅ Плов'));
  expect((await items()).map((i) => [i.title, i.assignments.length])).toEqual([['Плов', 1], ['Соль', 0]]);
});

test('«Добавить всё»: своё подтверждено, чужое ждёт ответа', async () => {
  group.ai.answer = [{ title: 'Чай', who: 'self' }, { title: 'Хлеб', who: 'other', person: 'Аня' }, { title: 'Нож' }];
  const all = await group.press(ali, button(await group.parse(ruslan, ali, '…'), 'Добавить всё'));
  expect(texts(all)).toMatch(/✅ Чай — берёт Али\n✅ Хлеб — ❓ ждём ответа: Аня\n✅ Нож — ⚠️ никто не взял/);
});

test('отказ ничего не добавляет, повторное нажатие не действует', async () => {
  group.ai.answer = [{ title: 'Чай' }, { title: 'Нож' }];
  const answer = await group.parse(ali, ali, '…');
  expect(texts(await group.press(ali, button(answer, 'Ничего')))).toMatch(/✖️ Чай\n✖️ Нож/);
  expect(texts(await group.press(ruslan, button(answer, '✅ Чай')))).toMatch(/Уже решено/);
  expect(await items()).toEqual([]);
});

test('двое одновременно добавили одно предложение — пункт один', async () => {
  group.ai.answer = [{ title: 'Чай' }];
  const add = button(await group.parse(ali, ali, '…'), '✅ Чай');
  await Promise.all([group.press(ali, add), group.press(ruslan, add)]);
  expect(await items()).toHaveLength(1);
});

test.each([
  ['quota', /На сегодня бесплатные запросы к AI закончились/],
  ['busy', /AI сейчас перегружен/],
  ['rejected', /Не получилось разобрать/],
] as const)('AI не ответил (%s): объясняем и предлагаем /add', async (reason, expected) => {
  group.ai.answer = new LlmError(reason, 'тест');
  const answer = texts(await group.parse(ali, ali, '…'));
  expect(answer).toMatch(expected);
  expect(answer).toMatch(/\/add/);
  expect(texts(await group.say(ali, '/add Чай'))).toMatch(/^Чай/);
});

test('без сообщения, без выезда и без вещей — понятный ответ', async () => {
  expect(texts(await group.say(ali, '/parse'))).toMatch(/Ответь командой \/parse/);
  expect(texts(await group.parse(ali, ali, 'погода супер'))).toMatch(/Вещей в этом сообщении не нашёл/);
  const other = createGroup();
  expect(texts(await other.parse(ali, ali, 'возьму чай'))).toMatch(/нет активного выезда/);
  expect(other.ai.asked).toEqual([]);
});

test('пересланное сообщение: «я возьму» относится к исходному автору', async () => {
  group.ai.answer = [{ title: 'Мангал', who: 'self' }];
  const forward_origin = { type: 'hidden_user', sender_user_name: 'Тимур', date: 0 } as const;
  expect(texts(await group.parse(ali, ali, 'я возьму мангал', { forward_origin } as never))).toMatch(/берёт Тимур\?/);
});

test('кнопки предложений из одной группы не действуют в другой', async () => {
  group.ai.answer = [{ title: 'Чай' }, { title: 'Нож' }];
  const answer = await group.parse(ali, ali, '…');
  const other = createGroup();
  await other.press(ruslan, button(answer, '✅ Чай'));
  await other.press(ruslan, button(answer, 'Добавить всё'));
  expect(await items()).toEqual([]);
});

const used = async () =>
  (await db.aiUsage.findFirst({ where: { chatId: group.chatId } }))?.count ?? 0;

test('дневной лимит чата: сверх него AI не спрашиваем, другой чат не страдает', async () => {
  const results = await Promise.all(
    Array.from({ length: PARSES_PER_DAY + 5 }, () => reserveParse(db, group.chatId)),
  );
  expect(results.filter(Boolean)).toHaveLength(PARSES_PER_DAY);

  const answer = texts(await group.parse(ali, ali, 'возьму чай'));
  expect(answer).toMatch(/дневной лимит[\s\S]*\/add/);
  expect(group.ai.asked).toEqual([]);

  const other = createGroup();
  chatIds.push(other.chatId);
  await other.say(ali, '/new Поход');
  await other.parse(ali, ali, 'возьму чай');
  expect(other.ai.asked).toHaveLength(1);
});

test('неудачный разбор в лимит не засчитывается, удачный — засчитывается', async () => {
  group.ai.answer = new LlmError('busy', 'тест');
  await group.parse(ali, ali, '…');
  expect(await used()).toBe(0);
  group.ai.answer = [];
  await group.parse(ali, ali, '…');
  expect(await used()).toBe(1);
});

test('старые счётчики удаляются, сегодняшние остаются', async () => {
  await reserveParse(db, group.chatId);
  await db.aiUsage.create({
    data: { chatId: group.chatId, day: new Date(Date.now() - 9 * 24 * 60 * 60 * 1000), count: 3 },
  });
  await forgetOldUsage(db);
  expect(await db.aiUsage.count({ where: { chatId: group.chatId } })).toBe(1);
});
